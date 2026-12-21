//! `<Interaction>`: Delight's own element for prototype interactions.
//!
//! It goes inside the layer people act on and becomes one of that layer's
//! interactions, never a node of its own. Every attribute is a static
//! literal; see `docs/prototypes.md` for the grammar.

use super::{Literal, Parser};
use crate::draft::InteractionDraft;
use crate::error::{closest, list};
use crate::text::clean_jsx_text;
use delight_protocol::{
    Action, Animation, ArtboardId, Back, CloseOverlay, DEFAULT_DURATION_MS, DelayTrigger, Easing,
    Edge, INTERACTION_ELEMENT, Interaction, KeyTrigger, MAX_DELAY_MS, MAX_DURATION_MS,
    MAX_INTENT_CHARS, Navigate, NodeId, OpenOverlay, OpenUrl, OverlayPosition, ProtocolError,
    ScalarValue, SetValue, SwapOverlay, TargetNode, ToggleValue, Transition, Trigger,
    is_allowed_url, is_valid_shortcut,
};
use oxc_ast::ast::{JSXAttribute, JSXChild, JSXElement};
use oxc_span::GetSpan;
use std::collections::HashSet;

/// Attributes that are not an action.
const OPTIONS: &[&str] = &[
    "on",
    "shortcut",
    "delay",
    "value",
    "target",
    "transition",
    "from",
    "duration",
    "easing",
    "position",
    "backdrop",
    "closeOnOutsideClick",
    "intent",
];

/// Transition attributes besides `transition` itself.
const TRANSITION_DETAILS: [&str; 3] = ["from", "duration", "easing"];

/// Overlay attributes.
const OVERLAY_DETAILS: [&str; 3] = ["position", "backdrop", "closeOnOutsideClick"];

/// What `<Interaction>` looks like, for corrections.
const EXAMPLE: &str = "<Interaction on=\"click\" navigate=\"ab_…\" />";

/// The attributes of one `<Interaction>`, by name.
struct Attributes<'b, 'a> {
    list: Vec<(&'b str, &'b JSXAttribute<'a>)>,
}

impl<'b, 'a> Attributes<'b, 'a> {
    fn get(&self, key: &str) -> Option<&'b JSXAttribute<'a>> {
        self.list
            .iter()
            .find(|(name, _)| *name == key)
            .map(|(_, attribute)| *attribute)
    }
}

impl Parser<'_> {
    /// Parses one `<Interaction>` element.
    pub(super) fn interaction(
        &self,
        element: &JSXElement<'_>,
    ) -> Result<InteractionDraft, ProtocolError> {
        let opening = &element.opening_element;
        let location = self.location(opening.span);
        if let Some(arguments) = &opening.type_arguments {
            return Err(self.error(
                arguments.span,
                "Type arguments are not accepted in markup.",
                "Remove the `<…>` after `Interaction`.",
            ));
        }
        for child in &element.children {
            let span = match child {
                JSXChild::Text(text) if clean_jsx_text(text.value.as_str()).is_none() => continue,
                JSXChild::ExpressionContainer(container)
                    if container.expression.as_expression().is_none() =>
                {
                    continue;
                }
                other => other.span(),
            };
            return Err(self.error(
                span,
                format!("`<{INTERACTION_ELEMENT}>` takes no children."),
                format!("Close it as `{EXAMPLE}` and put the content in the layer around it."),
            ));
        }

        let mut seen = HashSet::new();
        let mut attributes = Attributes { list: Vec::new() };
        for item in &opening.attributes {
            let attribute = self.attribute(item)?;
            let name = self.attribute_name(attribute)?;
            self.check_unique(attribute, name, &mut seen)?;
            if !Action::NAMES.contains(&name) && !OPTIONS.contains(&name) {
                return Err(self.unknown_interaction_attribute(attribute, name));
            }
            attributes.list.push((name, attribute));
        }
        let get = |key: &str| attributes.get(key);

        let trigger = self.trigger(opening.span, &attributes)?;

        let actions: Vec<(&str, &JSXAttribute<'_>)> = attributes
            .list
            .iter()
            .filter(|(name, _)| Action::NAMES.contains(name))
            .copied()
            .collect();
        let (kind, action_attribute) = match actions.as_slice() {
            [] => {
                return Err(self.error(
                    opening.span,
                    format!("`<{INTERACTION_ELEMENT}>` needs an action."),
                    format!(
                        "Add one action, such as `navigate=\"ab_…\"`, `openOverlay=\"ab_…\"`, \
                         `back` or `show=\"n_…\"`. Actions: {}.",
                        list(&Action::NAMES, 12)
                    ),
                ));
            }
            [only] => *only,
            [_, (second, attribute), ..] => {
                return Err(self.error(
                    attribute.span,
                    format!(
                        "One `<{INTERACTION_ELEMENT}>` takes one action, and `{second}` is a \
                         second one."
                    ),
                    format!(
                        "Write another `<{INTERACTION_ELEMENT}>` with the same `on` for \
                         `{second}`; they run in order."
                    ),
                ));
            }
        };

        // Details that only some actions take.
        let takes_transition = matches!(
            kind,
            "navigate" | "back" | "openOverlay" | "swapOverlay" | "closeOverlay"
        );
        let screen_actions = "`navigate`, `back`, `openOverlay`, `swapOverlay` and `closeOverlay`";
        let mut only_with: Vec<(&str, bool, &str)> = vec![
            ("value", kind == "set", "`set`"),
            (
                "target",
                kind == "set" || kind == "toggle",
                "`set` and `toggle`",
            ),
            ("transition", takes_transition, screen_actions),
        ];
        for detail in TRANSITION_DETAILS {
            only_with.push((detail, takes_transition, screen_actions));
        }
        for detail in OVERLAY_DETAILS {
            only_with.push((detail, kind == "openOverlay", "`openOverlay`"));
        }
        for (detail, allowed, which) in only_with {
            if !allowed && let Some(attribute) = get(detail) {
                return Err(self.error(
                    attribute.span,
                    format!("`{detail}` does not apply to `{kind}`."),
                    format!("Remove it: only {which} take `{detail}`."),
                ));
            }
        }

        let transition = if takes_transition {
            self.transition(&attributes)?
        } else {
            None
        };
        let mut screen_name = None;
        let action = match kind {
            "navigate" => {
                let (artboard_id, name) = self.screen_ref(action_attribute, kind)?;
                screen_name = name;
                Action::Navigate(Navigate {
                    artboard_id,
                    transition,
                })
            }
            "openOverlay" => {
                let (artboard_id, name) = self.screen_ref(action_attribute, kind)?;
                screen_name = name;
                let position = match get("position") {
                    None => OverlayPosition::default(),
                    Some(attribute) => {
                        let value = self.string_attribute(attribute, "position")?;
                        OverlayPosition::parse(&value).ok_or_else(|| {
                            let names: Vec<&str> =
                                OverlayPosition::ALL.iter().map(|p| p.as_str()).collect();
                            self.error(
                                attribute.span,
                                format!("`{value}` is not an overlay position."),
                                format!("Use one of: {}.", list(&names, 12)),
                            )
                        })?
                    }
                };
                Action::OpenOverlay(OpenOverlay {
                    artboard_id,
                    position,
                    backdrop: get("backdrop")
                        .map(|attribute| self.boolean(attribute, "backdrop"))
                        .transpose()?,
                    close_on_outside_click: get("closeOnOutsideClick")
                        .map(|attribute| self.boolean(attribute, "closeOnOutsideClick"))
                        .transpose()?,
                    transition,
                })
            }
            "swapOverlay" => {
                let (artboard_id, name) = self.screen_ref(action_attribute, kind)?;
                screen_name = name;
                Action::SwapOverlay(SwapOverlay {
                    artboard_id,
                    transition,
                })
            }
            "back" => {
                self.bare(action_attribute, kind)?;
                Action::Back(Back { transition })
            }
            "closeOverlay" => {
                self.bare(action_attribute, kind)?;
                Action::CloseOverlay(CloseOverlay { transition })
            }
            "scrollTo" => Action::ScrollTo(self.target_node(action_attribute, kind)?),
            "show" => Action::Show(self.target_node(action_attribute, kind)?),
            "hide" => Action::Hide(self.target_node(action_attribute, kind)?),
            "toggleVisibility" => {
                Action::ToggleVisibility(self.target_node(action_attribute, kind)?)
            }
            "openUrl" => {
                let url = self.string_attribute(action_attribute, kind)?;
                if !is_allowed_url(&url) {
                    return Err(self.error(
                        action_attribute.span,
                        format!("`{url}` is not an address a prototype may open."),
                        "Use a full `https://`, `http://`, `mailto:` or `tel:` address.",
                    ));
                }
                Action::OpenUrl(OpenUrl { url })
            }
            "set" => {
                let name = self.property_name(action_attribute, kind)?;
                let Some(value_attribute) = get("value") else {
                    return Err(self.error(
                        action_attribute.span,
                        format!("`set=\"{name}\"` needs a `value`."),
                        format!(
                            "Add the value to set, such as `value=\"active\"` for a variant or \
                             `value={{true}}` for a boolean property of `{name}`."
                        ),
                    ));
                };
                let value = match self.attribute_literal(value_attribute)? {
                    Literal::String(value) => ScalarValue::String(value),
                    Literal::Number(value) => ScalarValue::Number(value),
                    Literal::Bool(value) => ScalarValue::Bool(value),
                };
                Action::Set(SetValue {
                    node_id: self.optional_target(&attributes)?,
                    name,
                    value,
                })
            }
            "toggle" => Action::Toggle(ToggleValue {
                name: self.property_name(action_attribute, kind)?,
                node_id: self.optional_target(&attributes)?,
            }),
            other => {
                return Err(self.error(
                    action_attribute.span,
                    format!("`{other}` is not an action."),
                    format!("Use one of: {}.", list(&Action::NAMES, 12)),
                ));
            }
        };

        let intent = match get("intent") {
            None => None,
            Some(attribute) => {
                let intent = self.string_attribute(attribute, "intent")?;
                if intent.trim().is_empty() {
                    return Err(self.error(
                        attribute.span,
                        "`intent` cannot be empty.",
                        "Say what the interaction means in a few words, or leave `intent` out.",
                    ));
                }
                if intent.chars().count() > MAX_INTENT_CHARS {
                    return Err(self.error(
                        attribute.span,
                        format!("`intent` is longer than {MAX_INTENT_CHARS} characters."),
                        "Say what the interaction means in a few words.",
                    ));
                }
                Some(intent)
            }
        };

        Ok(InteractionDraft {
            interaction: Interaction {
                trigger,
                action,
                intent,
            },
            screen_name,
            location,
        })
    }

    fn trigger(
        &self,
        span: oxc_span::Span,
        attributes: &Attributes<'_, '_>,
    ) -> Result<Trigger, ProtocolError> {
        let get = |key: &str| attributes.get(key);
        let Some(on) = get("on") else {
            return Err(self.error(
                span,
                format!("`<{INTERACTION_ELEMENT}>` needs `on`, the trigger."),
                format!(
                    "Add `on=\"click\"` or another trigger: {}.",
                    list(&Trigger::NAMES, 12)
                ),
            ));
        };
        let name = self.string_attribute(on, "on")?;
        if name != "keyDown"
            && let Some(attribute) = get("shortcut")
        {
            return Err(self.error(
                attribute.span,
                "`shortcut` only goes with `on=\"keyDown\"`.",
                "Remove it, or write `on=\"keyDown\"`.",
            ));
        }
        if name != "afterDelay"
            && let Some(attribute) = get("delay")
        {
            return Err(self.error(
                attribute.span,
                "`delay` only goes with `on=\"afterDelay\"`.",
                "Remove it, or write `on=\"afterDelay\"`.",
            ));
        }
        Ok(match name.as_str() {
            "click" => Trigger::Click,
            "whileHovering" => Trigger::WhileHovering,
            "whilePressing" => Trigger::WhilePressing,
            "pointerEnter" => Trigger::PointerEnter,
            "pointerLeave" => Trigger::PointerLeave,
            "keyDown" => {
                let Some(attribute) = get("shortcut") else {
                    return Err(self.error(
                        on.span,
                        "`on=\"keyDown\"` needs a `shortcut`.",
                        "Name the key, such as `shortcut=\"Escape\"`, `shortcut=\"ArrowRight\"` \
                         or `shortcut=\"Mod+K\"`.",
                    ));
                };
                let shortcut = self.string_attribute(attribute, "shortcut")?;
                if !is_valid_shortcut(&shortcut) {
                    return Err(self.error(
                        attribute.span,
                        format!("`{shortcut}` is not a key or shortcut."),
                        "Write a key name such as `Escape`, `Enter`, `ArrowDown` or `k`, after \
                         optional modifiers joined by `+`: `Mod+K`, `Shift+Enter`.",
                    ));
                }
                Trigger::KeyDown(KeyTrigger { shortcut })
            }
            "afterDelay" => {
                let Some(attribute) = get("delay") else {
                    return Err(self.error(
                        on.span,
                        "`on=\"afterDelay\"` needs a `delay`.",
                        "Say how long to wait in milliseconds, such as `delay={1500}`.",
                    ));
                };
                let delay_ms = self.whole_number(attribute, "delay", MAX_DELAY_MS)?;
                Trigger::AfterDelay(DelayTrigger { delay_ms })
            }
            other => {
                let next = match closest(other, Trigger::NAMES) {
                    Some(suggestion) => format!("Did you mean `{suggestion}`?"),
                    None => format!("Use one of: {}.", list(&Trigger::NAMES, 12)),
                };
                return Err(self.error(on.span, format!("`{other}` is not a trigger."), next));
            }
        })
    }

    fn transition(
        &self,
        attributes: &Attributes<'_, '_>,
    ) -> Result<Option<Transition>, ProtocolError> {
        let get = |key: &str| attributes.get(key);
        let Some(attribute) = get("transition") else {
            for detail in TRANSITION_DETAILS {
                if let Some(attribute) = get(detail) {
                    return Err(self.error(
                        attribute.span,
                        format!("`{detail}` needs a `transition`."),
                        "Add one, such as `transition=\"push\"`, or remove it.",
                    ));
                }
            }
            return Ok(None);
        };
        let name = self.string_attribute(attribute, "transition")?;
        if name == "instant" {
            for detail in TRANSITION_DETAILS {
                if let Some(attribute) = get(detail) {
                    return Err(self.error(
                        attribute.span,
                        format!("An instant change has no `{detail}`."),
                        "Remove it, or choose an animation such as `transition=\"dissolve\"`.",
                    ));
                }
            }
            return Ok(None);
        }
        let Some(animation) = Animation::parse(&name) else {
            let mut names: Vec<&str> = vec!["instant"];
            names.extend(Animation::ALL.iter().map(|animation| animation.as_str()));
            let next = match closest(&name, names.iter().copied()) {
                Some(suggestion) => format!("Did you mean `{suggestion}`?"),
                None => format!("Use one of: {}.", list(&names, 12)),
            };
            return Err(self.error(
                attribute.span,
                format!("`{name}` is not a transition."),
                next,
            ));
        };
        let from = match get("from") {
            None => animation.is_directional().then_some(Edge::Right),
            Some(from) => {
                if !animation.is_directional() {
                    return Err(self.error(
                        from.span,
                        format!("`{name}` has no direction, so it takes no `from`."),
                        "Remove `from`, or use `push`, `slideIn`, `slideOut`, `moveIn` or \
                         `moveOut`.",
                    ));
                }
                let edge = self.string_attribute(from, "from")?;
                Some(Edge::parse(&edge).ok_or_else(|| {
                    self.error(
                        from.span,
                        format!("`{edge}` is not an edge."),
                        "Use `left`, `right`, `top` or `bottom`.",
                    )
                })?)
            }
        };
        let duration_ms = match get("duration") {
            None => DEFAULT_DURATION_MS,
            Some(duration) => self.whole_number(duration, "duration", MAX_DURATION_MS)?,
        };
        let easing = match get("easing") {
            None => Easing::default(),
            Some(easing) => {
                let value = self.string_attribute(easing, "easing")?;
                Easing::parse(&value).ok_or_else(|| {
                    let names: Vec<&str> = Easing::ALL.iter().map(|e| e.as_str()).collect();
                    self.error(
                        easing.span,
                        format!("`{value}` is not an easing."),
                        format!("Use one of: {}.", list(&names, 12)),
                    )
                })?
            }
        };
        Ok(Some(Transition {
            animation,
            from,
            duration_ms,
            easing,
        }))
    }

    /// A screen: an artboard ID, or a name the engine resolves.
    fn screen_ref(
        &self,
        attribute: &JSXAttribute<'_>,
        kind: &str,
    ) -> Result<(ArtboardId, Option<String>), ProtocolError> {
        let value = self.string_attribute(attribute, kind)?;
        if let Ok(id) = ArtboardId::parse(&value) {
            return Ok((id, None));
        }
        if NodeId::parse(&value).is_ok() {
            return Err(self.error(
                attribute.span,
                format!("`{kind}` takes a screen, and `{value}` is a layer."),
                "Write the artboard's ID (`ab_…`) or its exact name.",
            ));
        }
        if value.starts_with("ab_") {
            return Err(self.error(
                attribute.span,
                format!("`{value}` is not a valid artboard ID."),
                "Copy the artboard's ID from `context` or `canvas`, or write its exact name.",
            ));
        }
        if value.trim().is_empty() {
            return Err(self.error(
                attribute.span,
                format!("`{kind}` needs a screen."),
                "Write the artboard's ID (`ab_…`) or its exact name.",
            ));
        }
        Ok((InteractionDraft::unresolved_screen(), Some(value)))
    }

    /// A layer an action works on.
    fn target_node(
        &self,
        attribute: &JSXAttribute<'_>,
        kind: &str,
    ) -> Result<TargetNode, ProtocolError> {
        Ok(TargetNode {
            node_id: self.node_ref(attribute, kind)?,
        })
    }

    fn node_ref(&self, attribute: &JSXAttribute<'_>, kind: &str) -> Result<NodeId, ProtocolError> {
        let value = self.string_attribute(attribute, kind)?;
        NodeId::parse(&value).map_err(|_| {
            self.error(
                attribute.span,
                format!("`{kind}` takes a layer ID, and `{value}` is not one."),
                "Write the layer's `data-id` (`n_…`) as `read` returns it.",
            )
        })
    }

    fn optional_target(
        &self,
        attributes: &Attributes<'_, '_>,
    ) -> Result<Option<NodeId>, ProtocolError> {
        attributes
            .get("target")
            .map(|attribute| self.node_ref(attribute, "target"))
            .transpose()
    }

    /// The name of a variant axis or property, for `set` and `toggle`.
    fn property_name(
        &self,
        attribute: &JSXAttribute<'_>,
        kind: &str,
    ) -> Result<String, ProtocolError> {
        let name = self.string_attribute(attribute, kind)?;
        if name.trim().is_empty() {
            return Err(self.error(
                attribute.span,
                format!("`{kind}` needs the name of a variant axis or property."),
                format!("Write it as `{kind}=\"variant\"` or `{kind}=\"checked\"`."),
            ));
        }
        Ok(name)
    }

    /// An action written bare, such as `back`.
    fn bare(&self, attribute: &JSXAttribute<'_>, kind: &str) -> Result<(), ProtocolError> {
        match self.attribute_literal(attribute)? {
            Literal::Bool(true) => Ok(()),
            _ => Err(self.error(
                attribute.span,
                format!("`{kind}` takes no value."),
                format!("Write it bare: `<{INTERACTION_ELEMENT} on=\"click\" {kind} />`."),
            )),
        }
    }

    fn boolean(&self, attribute: &JSXAttribute<'_>, name: &str) -> Result<bool, ProtocolError> {
        match self.attribute_literal(attribute)? {
            Literal::Bool(value) => Ok(value),
            other => Err(self.error(
                attribute.span,
                format!("`{name}` takes a boolean, not {}.", other.describe()),
                format!("Write it as `{name}` or `{name}={{false}}`."),
            )),
        }
    }

    /// A whole number of milliseconds from 0 to `max`.
    fn whole_number(
        &self,
        attribute: &JSXAttribute<'_>,
        name: &str,
        max: u32,
    ) -> Result<u32, ProtocolError> {
        match self.attribute_literal(attribute)? {
            Literal::Number(value)
                if value.fract() == 0.0 && (0.0..=f64::from(max)).contains(&value) =>
            {
                Ok(value as u32)
            }
            Literal::Number(_) => Err(self.error(
                attribute.span,
                format!("`{name}` must be a whole number of milliseconds from 0 to {max}."),
                format!("Write it as `{name}={{300}}`."),
            )),
            other => Err(self.error(
                attribute.span,
                format!(
                    "`{name}` takes a number of milliseconds, not {}.",
                    other.describe()
                ),
                format!("Write it as `{name}={{300}}`."),
            )),
        }
    }

    fn unknown_interaction_attribute(
        &self,
        attribute: &JSXAttribute<'_>,
        name: &str,
    ) -> ProtocolError {
        let (message, next) = match name {
            "key" => (
                "`key` is not accepted.".to_owned(),
                "Name a key with `on=\"keyDown\" shortcut=\"Escape\"`.".to_owned(),
            ),
            "data-id" | "data-name" | "className" | "aria-label" | "style" => (
                format!("`<{INTERACTION_ELEMENT}>` is not a layer, so it takes no `{name}`."),
                "Put it on the element around the `<Interaction>`.".to_owned(),
            ),
            _ if name
                .strip_prefix("on")
                .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_uppercase())) =>
            {
                (
                    format!(
                        "Event handlers such as `{name}` are not accepted: markup is never run."
                    ),
                    "Name the trigger with `on`, such as `on=\"click\"`.".to_owned(),
                )
            }
            _ => {
                let mut accepted: Vec<&str> = Action::NAMES.to_vec();
                accepted.extend_from_slice(OPTIONS);
                let next = match closest(name, accepted.iter().copied()) {
                    Some(suggestion) => format!("Did you mean `{suggestion}`?"),
                    None => format!(
                        "It takes `on`, one action ({}) and the details that action needs.",
                        list(&Action::NAMES, 12)
                    ),
                };
                (
                    format!("`<{INTERACTION_ELEMENT}>` has no attribute `{name}`."),
                    next,
                )
            }
        };
        self.error(attribute.span, message, next)
    }
}
