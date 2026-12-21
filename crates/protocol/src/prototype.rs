//! Prototypes: how screens and layers respond when people use them.
//!
//! A prototype is data, never code. A layer carries [`Interaction`]s: a
//! [`Trigger`] (what the person does), an [`Action`] (what happens) and an
//! optional `intent` that says, in plain words, what the interaction means
//! for the product ("Pay and show the receipt"). An artboard may start a
//! [`Flow`]. Agents write interactions in the TSX subset as Delight's own
//! `<Interaction>` element inside the layer people act on:
//!
//! ```tsx
//! <Button label="Pay now">
//!   <Interaction on="click" navigate="ab_0193f2a4c1d27700" transition="push" />
//! </Button>
//! ```
//!
//! The editor's preview plays interactions; `read` with format `prototype`
//! returns them as a map of flows and screens; the React export turns them
//! into callback props and local state. Everything here is static: a later
//! agent reads exactly what a person will see happen.
//!
//! Interactions run in list order. Several may share a trigger: their
//! actions run one after another, so `closeOverlay` then `navigate` closes a
//! dialog and moves on. `whileHovering` and `whilePressing` undo their
//! action when the pointer leaves or the press ends.

use crate::ids::{ArtboardId, NodeId};
use crate::library::{ComponentDefinition, ComponentPropType};
use crate::model::ScalarValue;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Most interactions one layer may carry.
pub const MAX_INTERACTIONS: usize = 32;
/// Longest `intent`, in characters.
pub const MAX_INTENT_CHARS: usize = 120;
/// Longest flow name, in characters.
pub const MAX_FLOW_NAME_CHARS: usize = 80;
/// Longest flow description, in characters.
pub const MAX_FLOW_DESCRIPTION_CHARS: usize = 500;
/// Longest `openUrl` address, in bytes.
pub const MAX_URL_BYTES: usize = 2048;
/// Longest key shortcut, in characters.
pub const MAX_SHORTCUT_CHARS: usize = 32;
/// Longest `afterDelay` wait.
pub const MAX_DELAY_MS: u32 = 60_000;
/// Longest transition.
pub const MAX_DURATION_MS: u32 = 5_000;
/// A transition's length when none is given.
pub const DEFAULT_DURATION_MS: u32 = 300;
/// Address schemes `openUrl` accepts.
pub const URL_SCHEMES: &[&str] = &["https", "http", "mailto", "tel"];
/// The TSX element that carries an interaction:
/// `<Interaction on="click" navigate="ab_…" />`.
pub const INTERACTION_ELEMENT: &str = "Interaction";

/// The start of a flow: a named path through the prototype, such as
/// "Checkout", that the preview can play from this artboard.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Flow {
    pub name: String,
    /// What the flow shows, for people and agents choosing one.
    #[serde(default)]
    pub description: String,
}

/// One way a layer responds: when `trigger` happens, run `action`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Interaction {
    pub trigger: Trigger,
    pub action: Action,
    /// What the interaction means for the product, in a few plain words,
    /// such as "Pay and show the receipt". The React export names its
    /// callback after it (`onPayAndShowTheReceipt`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intent: Option<String>,
}

/// What a person does to start an interaction.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Trigger {
    /// A click or a tap, or Enter or Space on a focused control.
    Click,
    /// While the pointer is over the layer. The action is undone when it
    /// leaves: an overlay closes, a shown layer hides, a set value returns.
    WhileHovering,
    /// While the layer is pressed. The action is undone on release.
    WhilePressing,
    /// The pointer moves onto the layer.
    PointerEnter,
    /// The pointer moves off the layer.
    PointerLeave,
    /// A key is pressed anywhere while the layer's screen is showing.
    KeyDown(KeyTrigger),
    /// Time passes after the layer's screen opens.
    AfterDelay(DelayTrigger),
}

/// A key or shortcut.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KeyTrigger {
    /// A `KeyboardEvent.key` name, optionally after modifiers joined by `+`:
    /// `Escape`, `Enter`, `ArrowRight`, `k`, `Mod+K`, `Shift+Enter`. `Mod`
    /// is Command on a Mac and Control elsewhere.
    pub shortcut: String,
}

/// A wait after the screen opens.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DelayTrigger {
    pub delay_ms: u32,
}

/// What happens.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    /// Goes to another screen. Back returns.
    Navigate(Navigate),
    /// Returns to the previous screen, or closes the top overlay when one
    /// is open.
    Back(Back),
    /// Opens a screen over the current one, such as a dialog, a sheet or a
    /// menu.
    OpenOverlay(OpenOverlay),
    /// Replaces the top overlay with another screen.
    SwapOverlay(SwapOverlay),
    /// Closes the top overlay.
    CloseOverlay(CloseOverlay),
    /// Scrolls a layer of the showing screens into view.
    ScrollTo(TargetNode),
    /// Opens a web, mail or phone address in a new tab.
    OpenUrl(OpenUrl),
    /// Sets a variant or a declared property of a component instance, such
    /// as `variant: active` or `checked: true`.
    Set(SetValue),
    /// Flips a boolean property, or a variant axis with two options.
    Toggle(ToggleValue),
    /// Shows a hidden layer.
    Show(TargetNode),
    /// Hides a layer.
    Hide(TargetNode),
    /// Shows a hidden layer, or hides a shown one.
    ToggleVisibility(TargetNode),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Navigate {
    pub artboard_id: ArtboardId,
    /// Leave out to change screens at once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<Transition>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Back {
    /// Leave out to play the arrival transition in reverse.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<Transition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OpenOverlay {
    pub artboard_id: ArtboardId,
    #[serde(default)]
    pub position: OverlayPosition,
    /// Dims the screen behind. Leave out for the position's default: a
    /// backdrop for `center` and edge overlays, none for `anchor`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backdrop: Option<bool>,
    /// Closes the overlay when people click outside it. Leave out for the
    /// default, which is to close.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub close_on_outside_click: Option<bool>,
    /// Leave out for the position's default: a dissolve for `center` and
    /// `anchor`, a move in from the edge for edge overlays.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<Transition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SwapOverlay {
    pub artboard_id: ArtboardId,
    /// Leave out to swap at once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<Transition>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CloseOverlay {
    /// Leave out to play the overlay's opening transition in reverse.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<Transition>,
}

/// A layer an action works on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TargetNode {
    pub node_id: NodeId,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OpenUrl {
    /// An `https`, `http`, `mailto` or `tel` address.
    pub url: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetValue {
    /// The instance to change. Leave out for the layer the interaction is
    /// on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    /// A variant axis, such as `variant`, or a declared property, such as
    /// `checked`.
    pub name: String,
    /// An option name for a variant axis; a value of the property's type
    /// otherwise.
    pub value: ScalarValue,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ToggleValue {
    /// The instance to change. Leave out for the layer the interaction is
    /// on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    /// A boolean property, or a variant axis with exactly two options.
    pub name: String,
}

/// How one screen gives way to another.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub animation: Animation,
    /// The edge the new screen comes from, for `push`, `slideIn`,
    /// `slideOut`, `moveIn` and `moveOut`. Defaults to `right` for those and
    /// is left out for the others.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Edge>,
    #[serde(default = "default_duration")]
    pub duration_ms: u32,
    #[serde(default)]
    pub easing: Easing,
}

fn default_duration() -> u32 {
    DEFAULT_DURATION_MS
}

/// How the screens move. There is no `instant`: leave the transition out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Animation {
    /// The new screen fades in over the old one.
    Dissolve,
    /// The new screen pushes the old one out.
    Push,
    /// The new screen slides in over the old one, which shifts a little.
    SlideIn,
    /// The old screen slides out, uncovering the new one.
    SlideOut,
    /// The new screen moves in over the old one, which stays put.
    MoveIn,
    /// The old screen moves out, uncovering the new one.
    MoveOut,
    /// Layers with the same name on both screens move and resize from one
    /// to the other; the rest dissolve.
    Smart,
}

impl Animation {
    pub const ALL: [Animation; 7] = [
        Self::Dissolve,
        Self::Push,
        Self::SlideIn,
        Self::SlideOut,
        Self::MoveIn,
        Self::MoveOut,
        Self::Smart,
    ];

    /// Whether the animation comes from an edge.
    pub fn is_directional(self) -> bool {
        matches!(
            self,
            Self::Push | Self::SlideIn | Self::SlideOut | Self::MoveIn | Self::MoveOut
        )
    }

    /// The camelCase name, as written in markup and JSON.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dissolve => "dissolve",
            Self::Push => "push",
            Self::SlideIn => "slideIn",
            Self::SlideOut => "slideOut",
            Self::MoveIn => "moveIn",
            Self::MoveOut => "moveOut",
            Self::Smart => "smart",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|item| item.as_str() == name)
    }
}

/// A side of the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Edge {
    Left,
    Right,
    Top,
    Bottom,
}

impl Edge {
    pub const ALL: [Edge; 4] = [Self::Left, Self::Right, Self::Top, Self::Bottom];

    pub fn opposite(self) -> Self {
        match self {
            Self::Left => Self::Right,
            Self::Right => Self::Left,
            Self::Top => Self::Bottom,
            Self::Bottom => Self::Top,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Right => "right",
            Self::Top => "top",
            Self::Bottom => "bottom",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|item| item.as_str() == name)
    }
}

/// The pace of a transition.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Easing {
    Linear,
    EaseIn,
    #[default]
    EaseOut,
    EaseInOut,
    /// A soft spring that settles without bouncing.
    Spring,
}

impl Easing {
    pub const ALL: [Easing; 5] = [
        Self::Linear,
        Self::EaseIn,
        Self::EaseOut,
        Self::EaseInOut,
        Self::Spring,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Linear => "linear",
            Self::EaseIn => "easeIn",
            Self::EaseOut => "easeOut",
            Self::EaseInOut => "easeInOut",
            Self::Spring => "spring",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|item| item.as_str() == name)
    }
}

/// Where an overlay sits.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum OverlayPosition {
    /// In the middle of the screen, like a dialog.
    #[default]
    Center,
    /// Along the top edge, full width.
    Top,
    /// Along the bottom edge, full width, like a sheet.
    Bottom,
    /// Along the left edge, full height, like a drawer.
    Left,
    /// Along the right edge, full height.
    Right,
    /// Next to the layer that opened it, like a menu or a popover: below
    /// it, or above when there is no room below.
    Anchor,
}

impl OverlayPosition {
    pub const ALL: [OverlayPosition; 6] = [
        Self::Center,
        Self::Top,
        Self::Bottom,
        Self::Left,
        Self::Right,
        Self::Anchor,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Center => "center",
            Self::Top => "top",
            Self::Bottom => "bottom",
            Self::Left => "left",
            Self::Right => "right",
            Self::Anchor => "anchor",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|item| item.as_str() == name)
    }

    /// The edge an edge overlay is attached to.
    pub fn edge(self) -> Option<Edge> {
        match self {
            Self::Top => Some(Edge::Top),
            Self::Bottom => Some(Edge::Bottom),
            Self::Left => Some(Edge::Left),
            Self::Right => Some(Edge::Right),
            Self::Center | Self::Anchor => None,
        }
    }

    /// Whether the screen behind is dimmed when `backdrop` is left out.
    pub fn default_backdrop(self) -> bool {
        self != Self::Anchor
    }
}

impl Trigger {
    /// The camelCase name, as written in markup and JSON.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Click => "click",
            Self::WhileHovering => "whileHovering",
            Self::WhilePressing => "whilePressing",
            Self::PointerEnter => "pointerEnter",
            Self::PointerLeave => "pointerLeave",
            Self::KeyDown(_) => "keyDown",
            Self::AfterDelay(_) => "afterDelay",
        }
    }

    /// Every trigger name, in the order the editor lists them.
    pub const NAMES: [&'static str; 7] = [
        "click",
        "whileHovering",
        "whilePressing",
        "pointerEnter",
        "pointerLeave",
        "keyDown",
        "afterDelay",
    ];

    /// Whether the action is undone when the trigger ends.
    pub fn is_while(&self) -> bool {
        matches!(self, Self::WhileHovering | Self::WhilePressing)
    }

    /// Whether the trigger belongs to the screen rather than the pointer.
    pub fn is_screen_wide(&self) -> bool {
        matches!(self, Self::KeyDown(_) | Self::AfterDelay(_))
    }
}

impl Action {
    /// The camelCase name, as written in JSON.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Navigate(_) => "navigate",
            Self::Back(_) => "back",
            Self::OpenOverlay(_) => "openOverlay",
            Self::SwapOverlay(_) => "swapOverlay",
            Self::CloseOverlay(_) => "closeOverlay",
            Self::ScrollTo(_) => "scrollTo",
            Self::OpenUrl(_) => "openUrl",
            Self::Set(_) => "set",
            Self::Toggle(_) => "toggle",
            Self::Show(_) => "show",
            Self::Hide(_) => "hide",
            Self::ToggleVisibility(_) => "toggleVisibility",
        }
    }

    /// Every action name, in the order the editor lists them.
    pub const NAMES: [&'static str; 12] = [
        "navigate",
        "back",
        "openOverlay",
        "swapOverlay",
        "closeOverlay",
        "scrollTo",
        "openUrl",
        "set",
        "toggle",
        "show",
        "hide",
        "toggleVisibility",
    ];

    /// The screen the action shows, if any.
    pub fn artboard(&self) -> Option<&ArtboardId> {
        match self {
            Self::Navigate(action) => Some(&action.artboard_id),
            Self::OpenOverlay(action) => Some(&action.artboard_id),
            Self::SwapOverlay(action) => Some(&action.artboard_id),
            _ => None,
        }
    }

    /// The layer the action works on, when it names one. `set` and
    /// `toggle` without a `nodeId` work on the interaction's own layer.
    pub fn node(&self) -> Option<&NodeId> {
        match self {
            Self::ScrollTo(target)
            | Self::Show(target)
            | Self::Hide(target)
            | Self::ToggleVisibility(target) => Some(&target.node_id),
            Self::Set(action) => action.node_id.as_ref(),
            Self::Toggle(action) => action.node_id.as_ref(),
            _ => None,
        }
    }

    /// The layer the action names, to change it.
    pub fn node_mut(&mut self) -> Option<&mut NodeId> {
        match self {
            Self::ScrollTo(target)
            | Self::Show(target)
            | Self::Hide(target)
            | Self::ToggleVisibility(target) => Some(&mut target.node_id),
            Self::Set(action) => action.node_id.as_mut(),
            Self::Toggle(action) => action.node_id.as_mut(),
            _ => None,
        }
    }

    /// The screen the action shows, to change it.
    pub fn artboard_mut(&mut self) -> Option<&mut ArtboardId> {
        match self {
            Self::Navigate(action) => Some(&mut action.artboard_id),
            Self::OpenOverlay(action) => Some(&mut action.artboard_id),
            Self::SwapOverlay(action) => Some(&mut action.artboard_id),
            _ => None,
        }
    }

    /// Whether the action changes which screens show: a navigation, `back`
    /// or an overlay change.
    pub fn changes_screens(&self) -> bool {
        matches!(
            self,
            Self::Navigate(_)
                | Self::Back(_)
                | Self::OpenOverlay(_)
                | Self::SwapOverlay(_)
                | Self::CloseOverlay(_)
        )
    }

    /// The transition the action names, if any.
    pub fn transition(&self) -> Option<&Transition> {
        match self {
            Self::Navigate(action) => action.transition.as_ref(),
            Self::Back(action) => action.transition.as_ref(),
            Self::OpenOverlay(action) => action.transition.as_ref(),
            Self::SwapOverlay(action) => action.transition.as_ref(),
            Self::CloseOverlay(action) => action.transition.as_ref(),
            _ => None,
        }
    }

    fn transition_mut(&mut self) -> Option<&mut Option<Transition>> {
        match self {
            Self::Navigate(action) => Some(&mut action.transition),
            Self::Back(action) => Some(&mut action.transition),
            Self::OpenOverlay(action) => Some(&mut action.transition),
            Self::SwapOverlay(action) => Some(&mut action.transition),
            Self::CloseOverlay(action) => Some(&mut action.transition),
            _ => None,
        }
    }
}

impl Transition {
    /// A transition with the defaults: 300 ms, ease out, from the right
    /// when the animation has a direction.
    pub fn new(animation: Animation) -> Self {
        Self {
            animation,
            from: animation.is_directional().then_some(Edge::Right),
            duration_ms: DEFAULT_DURATION_MS,
            easing: Easing::default(),
        }
    }

    /// The same transition with `from` filled in for directional
    /// animations and dropped for the others.
    pub fn normalized(&self) -> Self {
        let mut out = self.clone();
        out.from = if self.animation.is_directional() {
            Some(self.from.unwrap_or(Edge::Right))
        } else {
            None
        };
        out
    }
}

impl Interaction {
    /// The same interaction with every transition normalized (see
    /// [`Transition::normalized`]). Stored interactions are normalized.
    pub fn normalized(&self) -> Self {
        let mut out = self.clone();
        if let Some(slot) = out.action.transition_mut()
            && let Some(transition) = slot.as_ref()
        {
            *slot = Some(transition.normalized());
        }
        out
    }

    /// The screen this interaction shows, if any.
    pub fn artboard(&self) -> Option<&ArtboardId> {
        self.action.artboard()
    }

    /// The layer this interaction works on, if it names one.
    pub fn node(&self) -> Option<&NodeId> {
        self.action.node()
    }
}

/// Points layer targets inside a duplicated subtree at the copies: a
/// target in `copies` (original to copy) is replaced; any other target,
/// and every screen, stays as it was.
pub fn remap_interactions(interactions: &mut [Interaction], copies: &BTreeMap<NodeId, NodeId>) {
    for interaction in interactions {
        if let Some(target) = interaction.action.node_mut()
            && let Some(copy) = copies.get(target)
        {
            *target = copy.clone();
        }
    }
}

/// Points screen targets at other screens: a target in `copies` (original
/// to copy) is replaced. Used when a page is duplicated, so the copy's
/// screens link to each other rather than back to the originals.
pub fn remap_screens(interactions: &mut [Interaction], copies: &BTreeMap<ArtboardId, ArtboardId>) {
    for interaction in interactions {
        if let Some(target) = interaction.action.artboard_mut()
            && let Some(copy) = copies.get(target)
        {
            *target = copy.clone();
        }
    }
}

/// Whether a `set` of `name` to `value` fits an instance of `definition`:
/// `name` is a variant axis and `value` one of its options, or `name` is a
/// declared property and `value` of its type. The write engine refuses a
/// new `set` that does not fit; undo and recovery leave one out.
pub fn set_fits(definition: &ComponentDefinition, name: &str, value: &ScalarValue) -> bool {
    if let Some(axis) = definition.variants.iter().find(|axis| axis.name == name) {
        return matches!(value, ScalarValue::String(option)
            if axis.options.iter().any(|known| &known.name == option));
    }
    definition
        .properties
        .iter()
        .find(|property| property.name == name)
        .is_some_and(|property| match (property.prop_type, value) {
            (ComponentPropType::String, ScalarValue::String(_))
            | (ComponentPropType::Boolean, ScalarValue::Bool(_)) => true,
            (ComponentPropType::Number, ScalarValue::Number(number)) => number.is_finite(),
            (ComponentPropType::Enum, ScalarValue::String(option)) => {
                property.options.iter().any(|known| known == option)
            }
            _ => false,
        })
}

/// Whether `name` can be toggled on an instance of `definition`: a variant
/// axis with two options, a boolean property, or an enum property with two
/// options.
pub fn toggle_fits(definition: &ComponentDefinition, name: &str) -> bool {
    if let Some(axis) = definition.variants.iter().find(|axis| axis.name == name) {
        return axis.options.len() == 2;
    }
    definition
        .properties
        .iter()
        .find(|property| property.name == name)
        .is_some_and(|property| {
            property.prop_type == ComponentPropType::Boolean
                || (property.prop_type == ComponentPropType::Enum && property.options.len() == 2)
        })
}

/// Whether `url` is an address `openUrl` accepts: an allowed scheme, no
/// spaces or control characters, at most [`MAX_URL_BYTES`].
pub fn is_allowed_url(url: &str) -> bool {
    if url.is_empty() || url.len() > MAX_URL_BYTES {
        return false;
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let Some((scheme, rest)) = url.split_once(':') else {
        return false;
    };
    let scheme = scheme.to_ascii_lowercase();
    if !URL_SCHEMES.contains(&scheme.as_str()) || rest.is_empty() {
        return false;
    }
    match scheme.as_str() {
        "http" | "https" => rest.starts_with("//") && rest.len() > 2,
        _ => true,
    }
}

/// Short key names a shortcut may use, with the `KeyboardEvent.key` value
/// each stands for. Preview and the React export both read them this way.
pub const SHORTCUT_KEY_ALIASES: &[(&str, &str)] = &[
    ("Esc", "Escape"),
    ("Space", " "),
    ("Spacebar", " "),
    ("Return", "Enter"),
    ("Del", "Delete"),
    ("Up", "ArrowUp"),
    ("Down", "ArrowDown"),
    ("Left", "ArrowLeft"),
    ("Right", "ArrowRight"),
];

/// The `KeyboardEvent.key` value a shortcut's key name stands for: `Space`
/// is `" "`, `Esc` is `Escape`; any other name stands for itself.
pub fn shortcut_key(name: &str) -> &str {
    SHORTCUT_KEY_ALIASES
        .iter()
        .find(|(alias, _)| *alias == name)
        .map_or(name, |(_, key)| key)
}

/// Modifier names a shortcut may start with.
pub const SHORTCUT_MODIFIERS: &[&str] = &["Mod", "Ctrl", "Meta", "Alt", "Shift"];

/// Whether `shortcut` is a key name, optionally after modifiers joined by
/// `+`: `Escape`, `ArrowDown`, `k`, `Mod+K`, `Shift+Enter`.
pub fn is_valid_shortcut(shortcut: &str) -> bool {
    if shortcut.is_empty() || shortcut.chars().count() > MAX_SHORTCUT_CHARS {
        return false;
    }
    if shortcut == "+" {
        return true;
    }
    let parts: Vec<&str> = shortcut.split('+').collect();
    let Some((key, modifiers)) = parts.split_last() else {
        return false;
    };
    let key_ok = !key.is_empty()
        && key
            .chars()
            .all(|c| c.is_alphanumeric() || c.is_ascii_punctuation())
        && (key.chars().count() == 1 || key.chars().all(|c| c.is_ascii_alphanumeric()));
    let mut seen = Vec::new();
    for modifier in modifiers {
        if !SHORTCUT_MODIFIERS.contains(modifier) || seen.contains(modifier) {
            return false;
        }
        seen.push(*modifier);
    }
    key_ok
}

/// Names the plain-English summary of an interaction needs.
pub trait PrototypeNames {
    /// The name of a screen, when it exists.
    fn screen(&self, id: &ArtboardId) -> Option<String>;
    /// The name of a layer, when it exists.
    fn layer(&self, id: &NodeId) -> Option<String>;
}

/// One interaction as a sentence, for people and agents reading a
/// prototype: `Click “Pay now” → go to Receipt (push from the right)`.
/// `on` names the layer the interaction is on. A missing screen or layer
/// reads `a missing screen` or `a missing layer`.
pub fn describe(interaction: &Interaction, on: &str, names: &dyn PrototypeNames) -> String {
    let when = match &interaction.trigger {
        Trigger::Click => format!("Click “{on}”"),
        Trigger::WhileHovering => format!("While hovering “{on}”"),
        Trigger::WhilePressing => format!("While pressing “{on}”"),
        Trigger::PointerEnter => format!("Pointer onto “{on}”"),
        Trigger::PointerLeave => format!("Pointer off “{on}”"),
        Trigger::KeyDown(key) => format!("Press {}", key.shortcut),
        Trigger::AfterDelay(delay) => format!("After {}", seconds(delay.delay_ms)),
    };
    let screen = |id: &ArtboardId| {
        names
            .screen(id)
            .unwrap_or_else(|| "a missing screen".to_owned())
    };
    let layer = |id: Option<&NodeId>| match id {
        None => format!("“{on}”"),
        Some(id) => names
            .layer(id)
            .map_or_else(|| "a missing layer".to_owned(), |name| format!("“{name}”")),
    };
    let how = |transition: Option<&Transition>| {
        transition.map_or_else(String::new, |transition| {
            let transition = transition.normalized();
            match transition.from {
                Some(from) => format!(
                    " ({} from the {})",
                    animation_words(transition.animation),
                    from.as_str()
                ),
                None => format!(" ({})", animation_words(transition.animation)),
            }
        })
    };
    let what = match &interaction.action {
        Action::Navigate(action) => format!(
            "go to {}{}",
            screen(&action.artboard_id),
            how(action.transition.as_ref())
        ),
        Action::Back(action) => format!("go back{}", how(action.transition.as_ref())),
        Action::OpenOverlay(action) => format!(
            "open {} as {}{}",
            screen(&action.artboard_id),
            overlay_words(action.position),
            how(action.transition.as_ref())
        ),
        Action::SwapOverlay(action) => format!(
            "swap the overlay for {}{}",
            screen(&action.artboard_id),
            how(action.transition.as_ref())
        ),
        Action::CloseOverlay(action) => {
            format!("close the overlay{}", how(action.transition.as_ref()))
        }
        Action::ScrollTo(target) => format!("scroll to {}", layer(Some(&target.node_id))),
        Action::OpenUrl(action) => format!("open {}", action.url),
        Action::Set(action) => format!(
            "set {} of {} to {}",
            action.name,
            layer(action.node_id.as_ref()),
            scalar_words(&action.value)
        ),
        Action::Toggle(action) => {
            format!(
                "toggle {} of {}",
                action.name,
                layer(action.node_id.as_ref())
            )
        }
        Action::Show(target) => format!("show {}", layer(Some(&target.node_id))),
        Action::Hide(target) => format!("hide {}", layer(Some(&target.node_id))),
        Action::ToggleVisibility(target) => {
            format!("show or hide {}", layer(Some(&target.node_id)))
        }
    };
    let mut sentence = format!("{when} → {what}");
    if interaction.trigger.is_while() {
        sentence.push_str(", undone after");
    }
    if let Some(intent) = &interaction.intent {
        sentence.push_str(&format!(". Means: {intent}"));
    }
    sentence
}

fn seconds(ms: u32) -> String {
    if ms.is_multiple_of(1000) {
        let s = ms / 1000;
        if s == 1 {
            "1 second".to_owned()
        } else {
            format!("{s} seconds")
        }
    } else {
        format!("{ms} ms")
    }
}

fn animation_words(animation: Animation) -> &'static str {
    match animation {
        Animation::Dissolve => "dissolve",
        Animation::Push => "push",
        Animation::SlideIn => "slide in",
        Animation::SlideOut => "slide out",
        Animation::MoveIn => "move in",
        Animation::MoveOut => "move out",
        Animation::Smart => "smart animate",
    }
}

fn overlay_words(position: OverlayPosition) -> &'static str {
    match position {
        OverlayPosition::Center => "a dialog",
        OverlayPosition::Top => "a panel along the top",
        OverlayPosition::Bottom => "a sheet along the bottom",
        OverlayPosition::Left => "a drawer on the left",
        OverlayPosition::Right => "a drawer on the right",
        OverlayPosition::Anchor => "a menu next to it",
    }
}

fn scalar_words(value: &ScalarValue) -> String {
    match value {
        ScalarValue::Bool(value) => value.to_string(),
        ScalarValue::Number(value) => {
            if value.fract() == 0.0 && value.abs() < 1e15 {
                format!("{}", *value as i64)
            } else {
                value.to_string()
            }
        }
        ScalarValue::String(value) => format!("“{value}”"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Names;
    impl PrototypeNames for Names {
        fn screen(&self, id: &ArtboardId) -> Option<String> {
            (id.as_str() == "ab_receipt01").then(|| "Receipt".to_owned())
        }
        fn layer(&self, id: &NodeId) -> Option<String> {
            (id.as_str() == "n_details01").then(|| "Details".to_owned())
        }
    }

    fn navigate(animation: Option<Animation>) -> Interaction {
        Interaction {
            trigger: Trigger::Click,
            action: Action::Navigate(Navigate {
                artboard_id: ArtboardId::parse("ab_receipt01").unwrap(),
                transition: animation.map(Transition::new),
            }),
            intent: None,
        }
    }

    #[test]
    fn interactions_serialize_with_tags_inside() {
        let value = serde_json::to_value(navigate(Some(Animation::Push))).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "trigger": {"kind": "click"},
                "action": {
                    "kind": "navigate",
                    "artboardId": "ab_receipt01",
                    "transition": {
                        "animation": "push",
                        "from": "right",
                        "durationMs": 300,
                        "easing": "easeOut"
                    }
                }
            })
        );
        let key = Interaction {
            trigger: Trigger::KeyDown(KeyTrigger {
                shortcut: "Escape".to_owned(),
            }),
            action: Action::CloseOverlay(CloseOverlay::default()),
            intent: Some("Dismiss".to_owned()),
        };
        let value = serde_json::to_value(&key).unwrap();
        assert_eq!(value["trigger"]["kind"], "keyDown");
        assert_eq!(value["trigger"]["shortcut"], "Escape");
        assert_eq!(value["action"], serde_json::json!({"kind": "closeOverlay"}));
        let back: Interaction = serde_json::from_value(value).unwrap();
        assert_eq!(back, key);
    }

    #[test]
    fn transitions_take_defaults_on_input() {
        let transition: Transition =
            serde_json::from_value(serde_json::json!({"animation": "dissolve"})).unwrap();
        assert_eq!(transition.duration_ms, DEFAULT_DURATION_MS);
        assert_eq!(transition.easing, Easing::EaseOut);
        assert_eq!(transition.from, None);
        let push = Transition {
            animation: Animation::Push,
            from: None,
            duration_ms: 200,
            easing: Easing::Linear,
        };
        assert_eq!(push.normalized().from, Some(Edge::Right));
        let dissolve = Transition {
            animation: Animation::Dissolve,
            from: Some(Edge::Left),
            duration_ms: 200,
            easing: Easing::Linear,
        };
        assert_eq!(dissolve.normalized().from, None);
    }

    #[test]
    fn remapping_moves_layer_targets_only() {
        let original = NodeId::parse("n_details01").unwrap();
        let copy = NodeId::parse("n_details02").unwrap();
        let mut list = vec![
            Interaction {
                trigger: Trigger::Click,
                action: Action::Show(TargetNode {
                    node_id: original.clone(),
                }),
                intent: None,
            },
            navigate(None),
        ];
        remap_interactions(&mut list, &BTreeMap::from([(original, copy.clone())]));
        assert_eq!(list[0].node(), Some(&copy));
        assert_eq!(
            list[1].artboard().map(ArtboardId::as_str),
            Some("ab_receipt01")
        );
    }

    #[test]
    fn urls_are_limited_to_safe_schemes() {
        assert!(is_allowed_url("https://example.com/pricing"));
        assert!(is_allowed_url("mailto:hello@example.com"));
        assert!(is_allowed_url("tel:+15551234567"));
        assert!(!is_allowed_url("javascript:alert(1)"));
        assert!(!is_allowed_url("https:"));
        assert!(!is_allowed_url("https://exa mple.com"));
        assert!(!is_allowed_url("/relative"));
        assert!(!is_allowed_url("data:text/html,hi"));
    }

    #[test]
    fn short_key_names_stand_for_keyboard_keys() {
        assert_eq!(shortcut_key("Space"), " ");
        assert_eq!(shortcut_key("Esc"), "Escape");
        assert_eq!(shortcut_key("ArrowDown"), "ArrowDown");
        assert_eq!(shortcut_key("k"), "k");
    }

    #[test]
    fn shortcuts_name_a_key_after_modifiers() {
        for good in [
            "Escape",
            "Enter",
            "ArrowRight",
            "k",
            "Mod+K",
            "Shift+Enter",
            "?",
            "+",
        ] {
            assert!(is_valid_shortcut(good), "{good}");
        }
        for bad in ["", "Mod+", "Hyper+K", "Shift+Shift+A", "Arrow Right", "a+b"] {
            assert!(!is_valid_shortcut(bad), "{bad}");
        }
    }

    #[test]
    fn descriptions_read_as_sentences() {
        let sentence = describe(&navigate(Some(Animation::Push)), "Pay now", &Names);
        assert_eq!(
            sentence,
            "Click “Pay now” → go to Receipt (push from the right)"
        );
        let hover = Interaction {
            trigger: Trigger::WhileHovering,
            action: Action::Show(TargetNode {
                node_id: NodeId::parse("n_details01").unwrap(),
            }),
            intent: Some("Preview the details".to_owned()),
        };
        assert_eq!(
            describe(&hover, "Info", &Names),
            "While hovering “Info” → show “Details”, undone after. Means: Preview the details"
        );
        let broken = Interaction {
            trigger: Trigger::AfterDelay(DelayTrigger { delay_ms: 2000 }),
            action: Action::Navigate(Navigate {
                artboard_id: ArtboardId::parse("ab_gone00001").unwrap(),
                transition: None,
            }),
            intent: None,
        };
        assert_eq!(
            describe(&broken, "Splash", &Names),
            "After 2 seconds → go to a missing screen"
        );
    }
}
