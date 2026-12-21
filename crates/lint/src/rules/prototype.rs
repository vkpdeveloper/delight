//! Rules on prototypes: interactions that point at nothing, and clicks a
//! keyboard can never reach.

use super::{Finding, Place, conditions_for};
use crate::policy::rule;
use crate::{LintContext, Target};
use delight_protocol::{
    Action, ComponentDefinition, ComponentPropType, Interaction, Issue, Node, NodeId, NodeKind,
    PropKey, PropValue, ScalarValue, Trigger,
};
use std::collections::{BTreeMap, BTreeSet};

/// Component kinds a keyboard can reach and press: controls, links and
/// the triggers of menus, tabs, dialogs and the like.
pub const INTERACTIVE_KINDS: &[&str] = &[
    "button",
    "link",
    "input",
    "input-otp",
    "textarea",
    "select",
    "select-trigger",
    "select-item",
    "combobox",
    "checkbox",
    "radio-group",
    "radio-group-item",
    "switch",
    "slider",
    "toggle",
    "toggle-group",
    "toggle-group-item",
    "tabs-trigger",
    "accordion-trigger",
    "collapsible-trigger",
    "dialog-trigger",
    "alert-dialog-trigger",
    "sheet-trigger",
    "drawer-trigger",
    "popover-trigger",
    "tooltip-trigger",
    "hover-card-trigger",
    "dropdown-menu-trigger",
    "dropdown-menu-item",
    "dropdown-menu-checkbox-item",
    "dropdown-menu-radio-item",
    "context-menu-item",
    "menubar-trigger",
    "menubar-item",
    "navigation-menu-trigger",
    "navigation-menu-link",
    "command-item",
    "pagination-link",
    "breadcrumb-link",
];

/// The kind of a component, the way the editor's preview names it:
/// `@shadcn/button` and `Button` are both `button`, and a part of a family
/// such as `DialogTitle` from `@shadcn/dialog` is its own kind,
/// `dialog-title`.
pub fn component_kind(definition: &ComponentDefinition) -> String {
    let mut name = String::with_capacity(definition.name.len() + 4);
    let mut previous: Option<char> = None;
    for c in definition.name.chars() {
        if c.is_ascii_uppercase()
            && previous.is_some_and(|p| p.is_ascii_lowercase() || p.is_ascii_digit())
        {
            name.push('-');
        }
        name.push(c.to_ascii_lowercase());
        previous = Some(c);
    }
    let family = definition
        .source
        .registry_item
        .as_deref()
        .and_then(|item| item.rsplit('/').next())
        .map(str::to_ascii_lowercase)
        .filter(|family| !family.is_empty());
    match family {
        Some(family) if name.starts_with(&format!("{family}-")) => name,
        Some(family) => family,
        None => name,
    }
}

/// Whether people can reach and press an instance of this component with a
/// keyboard.
pub fn is_interactive(definition: &ComponentDefinition) -> bool {
    INTERACTIVE_KINDS.contains(&component_kind(definition).as_str())
}

pub(crate) fn lint(
    ctx: &LintContext<'_>,
    target: Target<'_>,
    nodes: &[Node],
    changed: Option<&[NodeId]>,
) -> Vec<Issue> {
    let place = Place::of(&target);
    let changed: Option<BTreeSet<&NodeId>> = changed.map(|ids| ids.iter().collect());
    let local: BTreeMap<&NodeId, &Node> = nodes
        .iter()
        .filter(|node| node.artboard_id == target.artboard.id)
        .map(|node| (&node.id, node))
        .collect();
    let mut findings = Vec::new();
    for node in local.values().copied() {
        if node.interactions.is_empty()
            || changed.as_ref().is_some_and(|ids| !ids.contains(&&node.id))
        {
            continue;
        }
        let checker = Checker {
            ctx,
            node,
            local: &local,
            modes: &target.artboard.modes,
        };
        checker.broken_links(&mut findings);
        checker.keyboard_access(&mut findings);
    }
    findings
        .into_iter()
        .filter_map(|finding| ctx.issue(finding, &place))
        .collect()
}

struct Checker<'c, 'a> {
    ctx: &'c LintContext<'a>,
    node: &'c Node,
    /// The artboard's nodes the run was given, looked up before asking the
    /// project.
    local: &'c BTreeMap<&'c NodeId, &'c Node>,
    modes: &'c crate::index::Modes,
}

/// What looking up a layer found.
enum Lookup {
    Found(Box<Node>),
    Missing,
    /// Nothing can tell: the layer is not among the run's nodes and no
    /// project lookup was given.
    Unknown,
}

impl Checker<'_, '_> {
    fn finding(&self, rule_id: &'static str, message: String) -> Finding {
        Finding::new(rule_id, message)
            .node(Some(self.node.id.clone()))
            .conditions(conditions_for(None, self.modes))
    }

    fn layer(&self, id: &NodeId) -> Lookup {
        if let Some(node) = self.local.get(id) {
            return Lookup::Found(Box::new((*node).clone()));
        }
        match self.ctx.targets() {
            Some(targets) => targets
                .node(id)
                .map_or(Lookup::Missing, |node| Lookup::Found(Box::new(node))),
            None => Lookup::Unknown,
        }
    }

    fn broken_links(&self, findings: &mut Vec<Finding>) {
        for interaction in &self.node.interactions {
            if let Some(message) = self.broken(interaction) {
                findings.push(self.finding(rule::PROTOTYPE_BROKEN_LINK, message));
            }
        }
    }

    /// Why an interaction can't work, or `None` when it can (or when
    /// nothing can tell).
    fn broken(&self, interaction: &Interaction) -> Option<String> {
        let on = &self.node.name;
        let when = trigger_words(&interaction.trigger);
        if let Some(screen) = interaction.action.artboard() {
            let exists = self.ctx.targets()?.screen_exists(screen);
            if exists {
                return None;
            }
            let verb = match &interaction.action {
                Action::OpenOverlay(_) => "opens",
                Action::SwapOverlay(_) => "swaps in",
                _ => "goes to",
            };
            return Some(format!(
                "“{on}”: {when} {verb} screen {screen}, which no longer exists, so it does \
                 nothing in Preview. Link it to another screen or remove the interaction."
            ));
        }
        match &interaction.action {
            Action::ScrollTo(target)
            | Action::Show(target)
            | Action::Hide(target)
            | Action::ToggleVisibility(target) => match self.layer(&target.node_id) {
                Lookup::Missing => Some(format!(
                    "“{on}”: {when} {} layer {}, which no longer exists, so it does nothing in \
                     Preview. Point it at another layer or remove the interaction.",
                    layer_verb(&interaction.action),
                    target.node_id
                )),
                Lookup::Found(_) | Lookup::Unknown => None,
            },
            Action::Set(set) => {
                self.check_state(&when, set.node_id.as_ref(), &set.name, Some(&set.value))
            }
            Action::Toggle(toggle) => {
                self.check_state(&when, toggle.node_id.as_ref(), &toggle.name, None)
            }
            _ => None,
        }
    }

    /// A `set` (with its value) or a `toggle` (without) against the
    /// instance it changes.
    fn check_state(
        &self,
        when: &str,
        target: Option<&NodeId>,
        name: &str,
        value: Option<&ScalarValue>,
    ) -> Option<String> {
        let on = &self.node.name;
        let verb = if value.is_some() { "sets" } else { "toggles" };
        let instance = match target {
            None => self.node.clone(),
            Some(id) => match self.layer(id) {
                Lookup::Found(node) => *node,
                Lookup::Unknown => return None,
                Lookup::Missing => {
                    return Some(format!(
                        "“{on}”: {when} {verb} {name} on layer {id}, which no longer exists, so \
                         it does nothing in Preview. Point it at another layer or remove the \
                         interaction."
                    ));
                }
            },
        };
        let Some(data) = &instance.instance else {
            return Some(format!(
                "“{on}”: {when} {verb} {name} on “{}”, which is not a component instance, so \
                 there is nothing to change. Point it at an instance or remove the \
                 interaction.",
                instance.name
            ));
        };
        // A missing definition is reported on the instance itself.
        let definition = self.ctx.index.component(&data.component_id)?;
        let component = &definition.name;
        if let Some(axis) = definition.variants.iter().find(|axis| axis.name == name) {
            return match value {
                Some(ScalarValue::String(option))
                    if axis.options.iter().any(|known| &known.name == option) =>
                {
                    None
                }
                Some(other) => Some(format!(
                    "“{on}”: {when} sets {name} on “{}” to {}, but {component} has no {name} \
                     option by that name. Use one of: {}.",
                    instance.name,
                    scalar_text(other),
                    axis.options
                        .iter()
                        .map(|option| option.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                )),
                None if axis.options.len() == 2 => None,
                None => Some(format!(
                    "“{on}”: {when} toggles {name} on “{}”, but {component} has {} {name} \
                     options, so there is no other one to switch to. Use set with the option \
                     instead.",
                    instance.name,
                    axis.options.len()
                )),
            };
        }
        if let Some(property) = definition.properties.iter().find(|p| p.name == name) {
            let fits = match value {
                Some(value) => match (property.prop_type, value) {
                    (ComponentPropType::String, ScalarValue::String(_))
                    | (ComponentPropType::Boolean, ScalarValue::Bool(_)) => true,
                    (ComponentPropType::Number, ScalarValue::Number(number)) => number.is_finite(),
                    (ComponentPropType::Enum, ScalarValue::String(option)) => {
                        property.options.iter().any(|known| known == option)
                    }
                    _ => false,
                },
                None => property.prop_type == ComponentPropType::Boolean,
            };
            if fits {
                return None;
            }
            return Some(match value {
                Some(value) => format!(
                    "“{on}”: {when} sets {name} on “{}” to {}, which {component}'s {name} does not \
                     take. Set it to a {} instead.",
                    instance.name,
                    scalar_text(value),
                    type_words(property.prop_type)
                ),
                None => format!(
                    "“{on}”: {when} toggles {name} on “{}”, but {component}'s {name} is not a \
                     true-or-false property. Use set with a value instead.",
                    instance.name
                ),
            });
        }
        Some(format!(
            "“{on}”: {when} {verb} {name} on “{}”, but {component} has no variant or property \
             called {name} any more, so it does nothing in Preview. Pick one it has or remove \
             the interaction.",
            instance.name
        ))
    }

    fn keyboard_access(&self, findings: &mut Vec<Finding>) {
        let pressed = self.node.interactions.iter().any(|interaction| {
            matches!(interaction.trigger, Trigger::Click | Trigger::WhilePressing)
        });
        if !pressed {
            return;
        }
        let name = &self.node.name;
        let finding = match (&self.node.kind, &self.node.instance) {
            (NodeKind::Instance, Some(data)) => {
                let Some(definition) = self.ctx.index.component(&data.component_id) else {
                    return;
                };
                if is_interactive(definition) {
                    return;
                }
                // Telling controls from other components by name is a
                // guess, so this stays a suggestion.
                self.finding(
                    rule::PROTOTYPE_KEYBOARD_ACCESS,
                    format!(
                        "“{name}” responds to a click, but a {} is not a control, so a keyboard \
                         may not be able to reach it. Put the interaction on a Button or another \
                         control inside it, so everyone can use it.",
                        definition.name
                    ),
                )
                .uncertain(true)
            }
            _ => self.finding(
                rule::PROTOTYPE_KEYBOARD_ACCESS,
                format!(
                    "“{name}” responds to a click, but it is a plain {}, which a keyboard can't \
                     reach. Use the library's Button, or another control, for it, so everyone \
                     can use it.",
                    element_words(self.node)
                ),
            ),
        };
        findings.push(finding);
    }
}

fn trigger_words(trigger: &Trigger) -> String {
    match trigger {
        Trigger::Click => "a click".to_owned(),
        Trigger::WhileHovering => "hovering".to_owned(),
        Trigger::WhilePressing => "pressing it".to_owned(),
        Trigger::PointerEnter => "the pointer arriving".to_owned(),
        Trigger::PointerLeave => "the pointer leaving".to_owned(),
        Trigger::KeyDown(key) => format!("pressing {}", key.shortcut),
        Trigger::AfterDelay(delay) => format!("waiting {} ms", delay.delay_ms),
    }
}

fn layer_verb(action: &Action) -> &'static str {
    match action {
        Action::ScrollTo(_) => "scrolls to",
        Action::Show(_) => "shows",
        Action::Hide(_) => "hides",
        _ => "shows or hides",
    }
}

fn scalar_text(value: &ScalarValue) -> String {
    match value {
        ScalarValue::Bool(value) => value.to_string(),
        ScalarValue::Number(value) => super::short_number(*value),
        ScalarValue::String(value) => format!("“{value}”"),
    }
}

fn type_words(prop_type: ComponentPropType) -> &'static str {
    match prop_type {
        ComponentPropType::String => "text value",
        ComponentPropType::Number => "number",
        ComponentPropType::Boolean => "true or false",
        ComponentPropType::Enum => "one of its options",
    }
}

/// `div`, `text element` and the like, for messages.
fn element_words(node: &Node) -> String {
    let tag = match node.props.get(&PropKey::new("tag")) {
        Some(PropValue::String(tag)) => Some(tag.value.as_str()),
        _ => None,
    };
    match (node.kind, tag) {
        (_, Some(tag)) => format!("`{tag}`"),
        (NodeKind::Text, None) => "text element".to_owned(),
        (NodeKind::Image, None) => "image".to_owned(),
        (NodeKind::Instance, None) => "layer".to_owned(),
        _ => "`div`".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::{ComponentSource, OverrideRules};

    fn definition(name: &str, registry_item: Option<&str>) -> ComponentDefinition {
        ComponentDefinition {
            id: delight_protocol::ComponentId::parse("cmp_kind0001").unwrap(),
            name: name.to_owned(),
            description: String::new(),
            source: ComponentSource {
                registry_item: registry_item.map(str::to_owned),
                foundation: None,
                pinned_version: None,
                local_revision: 0,
            },
            properties: Vec::new(),
            variants: Vec::new(),
            slots: Vec::new(),
            states: Vec::new(),
            base_classes: String::new(),
            tsx: String::new(),
            override_rules: OverrideRules {
                allowed: Vec::new(),
                reserved: Vec::new(),
            },
            specimen_artboard_id: None,
            protected: false,
            revision: 0,
        }
    }

    #[test]
    fn kinds_follow_the_registry_family() {
        assert_eq!(component_kind(&definition("Button", None)), "button");
        assert_eq!(
            component_kind(&definition("Button", Some("@shadcn/button"))),
            "button"
        );
        assert_eq!(
            component_kind(&definition("TabsTrigger", Some("@shadcn/tabs"))),
            "tabs-trigger"
        );
        assert_eq!(
            component_kind(&definition("DialogTitle", Some("@shadcn/dialog"))),
            "dialog-title"
        );
        assert_eq!(
            component_kind(&definition("PrimaryAction", Some("@shadcn/button"))),
            "button"
        );
        assert!(is_interactive(&definition(
            "TabsTrigger",
            Some("@shadcn/tabs")
        )));
        assert!(!is_interactive(&definition("Card", Some("@shadcn/card"))));
        assert!(!is_interactive(&definition(
            "DialogTitle",
            Some("@shadcn/dialog")
        )));
    }
}
