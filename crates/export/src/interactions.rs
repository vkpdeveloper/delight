//! Prototype interactions in the React export.
//!
//! An exported screen keeps what its prototype means:
//!
//! - Screen changes (`navigate`, `back` and the overlay actions) become
//!   optional callback props, named after the interaction's intent
//!   (`onPayAndShowTheReceipt`) or the layer and trigger (`onPayNowClick`),
//!   with the interaction's sentence as their doc comment. The app wires
//!   them to its router.
//! - `show`, `hide` and `toggleVisibility` hold the layer's visibility in
//!   `useState` and render it conditionally. A layer hidden in the design is
//!   exported, hidden at first, when an interaction can show it.
//! - `set` and `toggle` hold the instance's variant or property in
//!   `useState` and pass the state to the instance.
//! - `scrollTo` becomes a ref and `scrollIntoView`; `openUrl` opens the
//!   address in a new tab.
//! - `keyDown` and `afterDelay` become effects on the window.
//!
//! [`wire`] works all of this out before the elements are built, because a
//! layer can be the target of an interaction on a layer that comes after it.

use crate::ExportSnapshot;
use crate::jsx::{Attr, AttrValue};
use crate::names::{camel_case, fmt_num, is_component_name, pascal_case};
use delight_protocol::mcp::ExportInteraction;
use delight_protocol::{
    Action, ArtboardId, ComponentDefinition, ComponentPropType, Interaction, Node, NodeId,
    NodeKind, PrototypeNames, ScalarValue, Trigger, describe, is_allowed_url,
};
use std::collections::{BTreeMap, BTreeSet};

/// A DOM event an element handles, in the order the attributes are written.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Event {
    Click,
    MouseEnter,
    MouseLeave,
    PointerDown,
    PointerUp,
}

impl Event {
    fn attr(self) -> &'static str {
        match self {
            Self::Click => "onClick",
            Self::MouseEnter => "onMouseEnter",
            Self::MouseLeave => "onMouseLeave",
            Self::PointerDown => "onPointerDown",
            Self::PointerUp => "onPointerUp",
        }
    }
}

/// One statement of a handler or an effect.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Statement {
    /// Calls a callback prop with no arguments. A handler that only does
    /// this passes the prop itself: `onClick={onPayNow}`.
    Callback(String),
    Code(String),
}

impl Statement {
    pub(crate) fn code(&self) -> String {
        match self {
            Self::Callback(name) => format!("{name}?.()"),
            Self::Code(code) => code.clone(),
        }
    }
}

/// A callback prop of the exported component.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Callback {
    pub name: String,
    /// Takes `active: boolean`: true when a while trigger starts, false
    /// when it ends.
    pub active: bool,
    /// The sentences of the interactions it stands for.
    pub docs: Vec<String>,
}

/// A `useState` the component declares.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct State {
    pub value: String,
    pub setter: String,
    /// The type argument, for a choice of option names.
    pub type_arg: Option<String>,
    pub initial: String,
}

/// Statements run by a key, with the condition that matches it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct KeyHandler {
    pub condition: String,
    pub prevent_default: bool,
    pub statements: Vec<String>,
}

/// Statements run once, a while after the screen opens.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DelayHandler {
    pub delay_ms: u32,
    pub statements: Vec<String>,
    /// Callback props the statements call, for the effect's dependencies.
    pub uses: Vec<String>,
}

/// Everything the prototype adds to an exported component.
#[derive(Clone, Debug, Default)]
pub(crate) struct Wiring {
    pub callbacks: Vec<Callback>,
    pub states: Vec<State>,
    /// Layers rendered only while a state is true: layer to state value.
    pub visibility: BTreeMap<NodeId, String>,
    /// Instance values held in state: (layer, axis or property) to state
    /// value.
    pub values: BTreeMap<(NodeId, String), String>,
    /// Scroll targets: layer to ref name.
    pub refs: BTreeMap<NodeId, String>,
    /// Handlers per layer, in the order the interactions come.
    pub handlers: BTreeMap<NodeId, Vec<(Event, Statement)>>,
    pub keys: Vec<KeyHandler>,
    /// Callback props the key handlers call.
    pub key_uses: Vec<String>,
    /// Whether a key handler needs the check for typing in a field.
    pub key_typing_guard: bool,
    pub delays: Vec<DelayHandler>,
    /// Every interaction on an exported layer, in tree order.
    pub interactions: Vec<ExportInteraction>,
    pub lossy: Vec<String>,
    pub unverified: Vec<String>,
    /// Identifiers taken in the component body.
    names: BTreeSet<String>,
}

impl Wiring {
    /// The React hooks the component uses.
    pub(crate) fn hooks(&self) -> BTreeSet<String> {
        let mut hooks = BTreeSet::new();
        if !self.states.is_empty() {
            hooks.insert("useState".to_owned());
        }
        if !self.refs.is_empty() {
            hooks.insert("useRef".to_owned());
        }
        if !self.keys.is_empty() || !self.delays.is_empty() {
            hooks.insert("useEffect".to_owned());
        }
        hooks
    }

    /// The event handler attributes for a layer, one per DOM event.
    pub(crate) fn handler_attrs(&self, id: &NodeId) -> Vec<Attr> {
        let Some(list) = self.handlers.get(id) else {
            return Vec::new();
        };
        let mut by_event: BTreeMap<Event, Vec<&Statement>> = BTreeMap::new();
        for (event, statement) in list {
            let statements = by_event.entry(*event).or_default();
            if !statements.contains(&statement) {
                statements.push(statement);
            }
        }
        by_event
            .into_iter()
            .map(|(event, statements)| match statements.as_slice() {
                [Statement::Callback(name)] => Attr {
                    name: event.attr().to_owned(),
                    value: AttrValue::Expr(name.clone()),
                },
                _ => Attr {
                    name: event.attr().to_owned(),
                    value: AttrValue::Arrow {
                        params: String::new(),
                        statements: statements.iter().map(|s| s.code()).collect(),
                        block: false,
                    },
                },
            })
            .collect()
    }

    /// The instance values held in state for a layer: axis or property
    /// name, then the state value.
    pub(crate) fn values_for(&self, id: &NodeId) -> Vec<(String, String)> {
        self.values
            .iter()
            .filter(|((node, _), _)| node == id)
            .map(|((_, name), value)| (name.clone(), value.clone()))
            .collect()
    }

    fn note_lossy(&mut self, note: String) {
        if !self.lossy.contains(&note) {
            self.lossy.push(note);
        }
    }

    fn note_unverified(&mut self, note: String) {
        if !self.unverified.contains(&note) {
            self.unverified.push(note);
        }
    }

    /// `base`, or `base2`, `base3`... so that it and the names derived from
    /// it with `also` are all free. Takes them.
    fn unique(&mut self, base: &str, also: impl Fn(&str) -> Vec<String>) -> String {
        let mut candidate = base.to_owned();
        let mut n = 2;
        loop {
            let mut wanted = also(&candidate);
            wanted.push(candidate.clone());
            if wanted.iter().all(|w| !self.names.contains(w)) {
                self.names.extend(wanted);
                return candidate;
            }
            candidate = format!("{base}{n}");
            n += 1;
        }
    }

    fn state(&mut self, base: &str, type_arg: Option<String>, initial: String) -> String {
        let value = self.unique(base, |v| vec![setter_name(v)]);
        self.states.push(State {
            setter: setter_name(&value),
            value: value.clone(),
            type_arg,
            initial,
        });
        value
    }

    fn setter_of(&self, value: &str) -> String {
        self.states
            .iter()
            .find(|s| s.value == value)
            .map_or_else(|| setter_name(value), |s| s.setter.clone())
    }

    fn initial_of(&self, value: &str) -> String {
        self.states
            .iter()
            .find(|s| s.value == value)
            .map(|s| s.initial.clone())
            .unwrap_or_default()
    }

    /// The callback prop for a screen change: shared by interactions with
    /// the same name and signature, numbered otherwise.
    fn callback(&mut self, base: &str, active: bool, doc: String) -> String {
        if let Some(existing) = self
            .callbacks
            .iter_mut()
            .find(|c| c.name == base && c.active == active)
        {
            if !existing.docs.contains(&doc) {
                existing.docs.push(doc);
            }
            return existing.name.clone();
        }
        let name = self.unique(base, |_| Vec::new());
        self.callbacks.push(Callback {
            name: name.clone(),
            active,
            docs: vec![doc],
        });
        name
    }
}

fn setter_name(value: &str) -> String {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) => format!("set{}{}", first.to_ascii_uppercase(), chars.as_str()),
        None => "set".to_owned(),
    }
}

fn json(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_owned())
}

/// Screen and layer names for interaction sentences.
struct Names<'a> {
    snapshot: &'a ExportSnapshot,
}

impl PrototypeNames for Names<'_> {
    fn screen(&self, id: &ArtboardId) -> Option<String> {
        self.snapshot
            .artboards
            .iter()
            .find(|a| a.id == *id)
            .map(|a| a.name.clone())
    }

    fn layer(&self, id: &NodeId) -> Option<String> {
        self.snapshot
            .nodes
            .iter()
            .find(|n| n.id == *id)
            .map(|n| n.name.clone())
    }
}

fn quote(name: &str) -> String {
    format!("\u{201c}{name}\u{201d}")
}

/// The callback name for a screen change: `on` and the intent, or the
/// layer and trigger when there is no intent.
fn callback_name(node: &Node, interaction: &Interaction) -> String {
    if let Some(intent) = interaction.intent.as_deref() {
        let base = pascal_case(intent, "");
        if !base.is_empty() {
            return format!("on{base}");
        }
    }
    let layer = pascal_case(&node.name, "Layer");
    match &interaction.trigger {
        Trigger::Click => format!("on{layer}Click"),
        Trigger::WhileHovering => format!("on{layer}Hover"),
        Trigger::WhilePressing => format!("on{layer}Press"),
        Trigger::PointerEnter => format!("on{layer}PointerEnter"),
        Trigger::PointerLeave => format!("on{layer}PointerLeave"),
        Trigger::KeyDown(key) => {
            format!(
                "onPress{}",
                pascal_case(&key.shortcut.replace('+', " "), "Key")
            )
        }
        Trigger::AfterDelay(delay) => {
            if delay.delay_ms % 1000 == 0 {
                let seconds = delay.delay_ms / 1000;
                let unit = if seconds == 1 { "Second" } else { "Seconds" };
                format!("onAfter{seconds}{unit}")
            } else {
                format!("onAfter{}Ms", delay.delay_ms)
            }
        }
    }
}

/// The condition that matches a shortcut such as `Escape` or `Mod+K`;
/// whether it has modifiers, so the browser's own shortcut is prevented;
/// and whether it is a printable key with no modifier, which must not fire
/// while people type in a field (the condition calls `isTyping`).
fn key_condition(shortcut: &str) -> (String, bool, bool) {
    let (key, modifiers): (&str, Vec<&str>) = if shortcut == "+" {
        ("+", Vec::new())
    } else {
        let mut parts: Vec<&str> = shortcut.split('+').collect();
        let key = parts.pop().unwrap_or_default();
        (delight_protocol::shortcut_key(key), parts)
    };
    let mut conditions: Vec<String> = modifiers
        .iter()
        .map(|modifier| {
            let pressed = match *modifier {
                "Mod" => "(event.metaKey || event.ctrlKey)",
                "Ctrl" => "event.ctrlKey",
                "Meta" => "event.metaKey",
                "Alt" => "event.altKey",
                _ => "event.shiftKey",
            };
            pressed.to_owned()
        })
        .collect();
    let single = key.chars().count() == 1;
    if single && key.chars().all(|c| c.is_alphabetic()) {
        conditions.push(format!(
            "event.key.toLowerCase() === {}",
            json(&key.to_lowercase())
        ));
    } else {
        conditions.push(format!("event.key === {}", json(key)));
    }
    let prevent = modifiers.iter().any(|m| *m != "Shift");
    // A printable key with no modifier would fire while people type.
    let typing_guard = single && !prevent;
    if typing_guard {
        conditions.push("!isTyping(event)".to_owned());
    }
    (conditions.join(" && "), prevent, typing_guard)
}

/// What a `set` or `toggle` can hold for an instance's axis or property.
enum ValueKind {
    Axis(Vec<String>),
    Property(ComponentPropType, Vec<String>),
}

/// How an instance's axis or property is held in state: its kind, the
/// type argument and the design's value as a literal.
fn value_shape(
    def: &ComponentDefinition,
    node: &Node,
    name: &str,
) -> Option<(ValueKind, Option<String>, String)> {
    let data = node.instance.as_ref()?;
    if let Some(axis) = def.variants.iter().find(|a| a.name == name) {
        let options: Vec<String> = axis.options.iter().map(|o| o.name.clone()).collect();
        if options.is_empty() {
            return None;
        }
        let current = data
            .variants
            .get(name)
            .filter(|o| options.contains(o))
            .cloned()
            .or_else(|| {
                options
                    .contains(&axis.default_option)
                    .then(|| axis.default_option.clone())
            })
            .unwrap_or_else(|| options[0].clone());
        let type_arg = options
            .iter()
            .map(|o| json(o))
            .collect::<Vec<_>>()
            .join(" | ");
        return Some((ValueKind::Axis(options), Some(type_arg), json(&current)));
    }
    let property = def.properties.iter().find(|p| p.name == name)?;
    let current = data.props.get(name).or(property.default_value.as_ref());
    let (type_arg, initial) = match property.prop_type {
        ComponentPropType::Boolean => (
            None,
            match current {
                Some(ScalarValue::Bool(true)) => "true".to_owned(),
                _ => "false".to_owned(),
            },
        ),
        ComponentPropType::Number => (
            None,
            match current {
                Some(ScalarValue::Number(n)) => fmt_num(*n),
                _ => "0".to_owned(),
            },
        ),
        ComponentPropType::String => (
            None,
            match current {
                Some(ScalarValue::String(s)) => json(s),
                _ => json(""),
            },
        ),
        ComponentPropType::Enum => {
            if property.options.is_empty() {
                (
                    None,
                    match current {
                        Some(ScalarValue::String(s)) => json(s),
                        _ => json(""),
                    },
                )
            } else {
                let picked = match current {
                    Some(ScalarValue::String(s)) if property.options.contains(s) => s.clone(),
                    _ => property.options[0].clone(),
                };
                (
                    Some(
                        property
                            .options
                            .iter()
                            .map(|o| json(o))
                            .collect::<Vec<_>>()
                            .join(" | "),
                    ),
                    json(&picked),
                )
            }
        }
    };
    Some((
        ValueKind::Property(property.prop_type, property.options.clone()),
        type_arg,
        initial,
    ))
}

/// `value` as a literal the axis or property accepts.
fn value_literal(kind: &ValueKind, value: &ScalarValue) -> Option<String> {
    match (kind, value) {
        (ValueKind::Axis(options), ScalarValue::String(s)) => options.contains(s).then(|| json(s)),
        (ValueKind::Property(ComponentPropType::Boolean, _), ScalarValue::Bool(b)) => {
            Some(b.to_string())
        }
        (ValueKind::Property(ComponentPropType::Number, _), ScalarValue::Number(n))
            if n.is_finite() =>
        {
            Some(fmt_num(*n))
        }
        (ValueKind::Property(ComponentPropType::String, _), ScalarValue::String(s)) => {
            Some(json(s))
        }
        (ValueKind::Property(ComponentPropType::Enum, options), ScalarValue::String(s))
            if options.is_empty() || options.contains(s) =>
        {
            Some(json(s))
        }
        _ => None,
    }
}

/// The update that flips an axis with two options or a boolean property.
fn toggle_update(kind: &ValueKind) -> Option<String> {
    match kind {
        ValueKind::Axis(options) => match options.as_slice() {
            [a, b] => Some(format!(
                "(value) => (value === {} ? {} : {})",
                json(a),
                json(b),
                json(a)
            )),
            _ => None,
        },
        ValueKind::Property(ComponentPropType::Boolean, _) => Some("(value) => !value".to_owned()),
        ValueKind::Property(..) => None,
    }
}

/// Where a trigger's statements go: when it starts and, for a while
/// trigger, when it ends.
enum Slot {
    Events(Event, Option<Event>),
    Key(String),
    Delay(u32),
}

fn slot(trigger: &Trigger) -> Slot {
    match trigger {
        Trigger::Click => Slot::Events(Event::Click, None),
        Trigger::WhileHovering => Slot::Events(Event::MouseEnter, Some(Event::MouseLeave)),
        Trigger::WhilePressing => Slot::Events(Event::PointerDown, Some(Event::PointerUp)),
        Trigger::PointerEnter => Slot::Events(Event::MouseEnter, None),
        Trigger::PointerLeave => Slot::Events(Event::MouseLeave, None),
        Trigger::KeyDown(key) => Slot::Key(key.shortcut.clone()),
        Trigger::AfterDelay(delay) => Slot::Delay(delay.delay_ms),
    }
}

/// Whether a layer an action names is written by the export.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Reach {
    Written,
    /// In the export but not written, such as a layer under a hidden
    /// parent. The action does nothing there, as in Preview.
    Unwritten,
    /// Not in the export, and why.
    Outside(&'static str),
}

/// The layers an export covers, and which of them it writes.
struct Scope<'a> {
    /// Every layer in the export, hidden ones too, in tree order.
    order: Vec<&'a Node>,
    by_id: BTreeMap<&'a NodeId, &'a Node>,
    roots: BTreeSet<&'a NodeId>,
}

impl<'a> Scope<'a> {
    fn new(roots: &[&'a Node], children: &BTreeMap<Option<NodeId>, Vec<&'a Node>>) -> Self {
        let mut order = Vec::new();
        let mut stack: Vec<&'a Node> = roots.iter().rev().copied().collect();
        while let Some(node) = stack.pop() {
            order.push(node);
            if let Some(kids) = children.get(&Some(node.id.clone())) {
                stack.extend(kids.iter().rev().copied());
            }
        }
        let by_id = order.iter().map(|&n| (&n.id, n)).collect();
        let roots = roots.iter().map(|&n| &n.id).collect();
        Self {
            order,
            by_id,
            roots,
        }
    }

    /// The layers the export writes: visible ones, and hidden ones an
    /// interaction can show, under a written parent.
    fn live(&self, revealed: &BTreeSet<NodeId>) -> Vec<&'a Node> {
        let mut live: BTreeSet<&NodeId> = BTreeSet::new();
        let mut out = Vec::new();
        for &node in &self.order {
            let shown = node.visible || revealed.contains(&node.id);
            let parent_live = self.roots.contains(&node.id)
                || node.parent_id.as_ref().is_some_and(|p| live.contains(p));
            if shown && parent_live {
                live.insert(&node.id);
                out.push(node);
            }
        }
        out
    }
}

/// Works out what the prototype adds to an export of `roots` and their
/// descendants. `fixed_roots` keeps the roots themselves always rendered,
/// for a single-layer export.
pub(crate) fn wire<'a>(
    snapshot: &'a ExportSnapshot,
    roots: &[&'a Node],
    children: &BTreeMap<Option<NodeId>, Vec<&'a Node>>,
    fixed_roots: bool,
) -> Wiring {
    let scope = Scope::new(roots, children);
    if scope.order.iter().all(|n| n.interactions.is_empty()) {
        return Wiring::default();
    }

    // Hidden layers an interaction on a written layer can show, until no
    // more turn up: a shown layer can hold interactions that show others.
    let can_reveal = |id: &NodeId| {
        scope
            .by_id
            .get(id)
            .is_some_and(|n| !n.visible && !(fixed_roots && scope.roots.contains(id)))
    };
    let mut revealed: BTreeSet<NodeId> = BTreeSet::new();
    loop {
        let mut more = false;
        for node in scope.live(&revealed) {
            for interaction in &node.interactions {
                if let Action::Show(target) | Action::ToggleVisibility(target) = &interaction.action
                    && can_reveal(&target.node_id)
                    && revealed.insert(target.node_id.clone())
                {
                    more = true;
                }
            }
        }
        if !more {
            break;
        }
    }
    let live = scope.live(&revealed);
    let live_ids: BTreeSet<&NodeId> = live.iter().map(|n| &n.id).collect();

    let mut wiring = Wiring::default();
    let names = Names { snapshot };
    let definition = |node: &Node| {
        let data = node.instance.as_ref()?;
        snapshot
            .library
            .components
            .iter()
            .find(|c| c.id == data.component_id)
            .filter(|def| is_component_name(&def.name))
    };
    let reach = |id: &NodeId| {
        if live_ids.contains(id) {
            Reach::Written
        } else if scope.by_id.contains_key(id) {
            Reach::Unwritten
        } else if snapshot.nodes.iter().any(|n| n.id == *id) {
            Reach::Outside(if fixed_roots {
                "is not part of this export"
            } else {
                "is on another screen"
            })
        } else {
            Reach::Outside("no longer exists")
        }
    };

    for node in &live {
        for interaction in &node.interactions {
            let on = quote(&node.name);
            let summary = describe(interaction, &node.name, &names);
            let trigger = &interaction.trigger;
            let active = trigger.is_while();
            if matches!(trigger, Trigger::Click | Trigger::WhilePressing)
                && node.kind != NodeKind::Instance
            {
                wiring.note_unverified(format!(
                    "{on} responds to clicks but is a plain element that keyboards can't reach; use a button or another control component."
                ));
            }

            // What the interaction does when its trigger starts and, for a
            // while trigger, when it ends.
            let mut start: Option<Statement> = None;
            let mut end: Option<Statement> = None;
            let mut handler = None;
            match &interaction.action {
                action if action.changes_screens() => {
                    let sentence = summary.trim_end_matches('.');
                    let doc = if active {
                        format!(
                            "{sentence}. Called with true when it starts and false when it ends."
                        )
                    } else {
                        format!("{sentence}.")
                    };
                    let name = wiring.callback(&callback_name(node, interaction), active, doc);
                    if active {
                        start = Some(Statement::Code(format!("{name}?.(true)")));
                        end = Some(Statement::Code(format!("{name}?.(false)")));
                    } else {
                        start = Some(Statement::Callback(name.clone()));
                    }
                    if let Some(screen) = action.artboard()
                        && !snapshot.artboards.iter().any(|a| a.id == *screen)
                    {
                        wiring.note_unverified(format!(
                            "{on} leads to a screen that no longer exists; its callback {name} is still exported for the app to wire."
                        ));
                    }
                    handler = Some(name);
                }
                Action::ScrollTo(target) => match reach(&target.node_id) {
                    Reach::Written => {
                        let target_node = scope.by_id[&target.node_id];
                        let name = match wiring.refs.get(&target.node_id) {
                            Some(name) => name.clone(),
                            None => {
                                let base = format!("{}Ref", camel_case(&target_node.name, "Layer"));
                                let name = wiring.unique(&base, |_| Vec::new());
                                wiring.refs.insert(target.node_id.clone(), name.clone());
                                name
                            }
                        };
                        start = Some(Statement::Code(format!(
                            "{name}.current?.scrollIntoView({{ behavior: \"smooth\" }})"
                        )));
                    }
                    Reach::Unwritten => {}
                    Reach::Outside(why) => wiring.note_lossy(format!(
                        "{on} scrolls to a layer that {why}, so it does nothing in the export."
                    )),
                },
                Action::OpenUrl(open) => {
                    if is_allowed_url(&open.url) {
                        start = Some(Statement::Code(format!(
                            "window.open({}, \"_blank\", \"noopener,noreferrer\")",
                            json(&open.url)
                        )));
                    } else {
                        wiring.note_lossy(format!(
                            "{on} opens an address that is not a web, mail or phone address, so it was left out."
                        ));
                    }
                }
                Action::Show(target) | Action::Hide(target) | Action::ToggleVisibility(target) => {
                    if fixed_roots && scope.roots.contains(&target.node_id) {
                        wiring.note_lossy(format!(
                            "{on} shows or hides the exported layer itself; render it conditionally where you use it."
                        ));
                    } else {
                        match reach(&target.node_id) {
                            Reach::Written => {
                                let target_node = scope.by_id[&target.node_id];
                                let value = match wiring.visibility.get(&target.node_id) {
                                    Some(value) => value.clone(),
                                    None => {
                                        let base = format!(
                                            "{}Visible",
                                            camel_case(&target_node.name, "Layer")
                                        );
                                        let value = wiring.state(
                                            &base,
                                            None,
                                            target_node.visible.to_string(),
                                        );
                                        wiring
                                            .visibility
                                            .insert(target.node_id.clone(), value.clone());
                                        value
                                    }
                                };
                                let setter = wiring.setter_of(&value);
                                let initial = wiring.initial_of(&value);
                                let flip = format!("{setter}((visible) => !visible)");
                                let (first, undo) = match &interaction.action {
                                    Action::Show(_) => (format!("{setter}(true)"), None),
                                    Action::Hide(_) => (format!("{setter}(false)"), None),
                                    _ => (flip.clone(), Some(flip)),
                                };
                                start = Some(Statement::Code(first));
                                if active {
                                    end = Some(Statement::Code(
                                        undo.unwrap_or_else(|| format!("{setter}({initial})")),
                                    ));
                                }
                            }
                            Reach::Unwritten => {}
                            Reach::Outside(why) => wiring.note_lossy(format!(
                                "{on} shows or hides a layer that {why}, so it does nothing in the export."
                            )),
                        }
                    }
                }
                Action::Set(set) => {
                    let target_id = set.node_id.as_ref().unwrap_or(&node.id);
                    if let Some((value, kind)) = value_state(
                        &mut wiring,
                        &scope,
                        target_id,
                        &set.name,
                        &on,
                        &definition,
                        &reach,
                    ) {
                        let setter = wiring.setter_of(&value);
                        match value_literal(&kind, &set.value) {
                            Some(literal) => {
                                start = Some(Statement::Code(format!("{setter}({literal})")));
                                if active {
                                    let initial = wiring.initial_of(&value);
                                    end = Some(Statement::Code(format!("{setter}({initial})")));
                                }
                            }
                            None => wiring.note_lossy(format!(
                                "{on} sets {} to a value it doesn't take, so it was left out.",
                                set.name
                            )),
                        }
                    }
                }
                Action::Toggle(toggle) => {
                    let target_id = toggle.node_id.as_ref().unwrap_or(&node.id);
                    if let Some((value, kind)) = value_state(
                        &mut wiring,
                        &scope,
                        target_id,
                        &toggle.name,
                        &on,
                        &definition,
                        &reach,
                    ) {
                        let setter = wiring.setter_of(&value);
                        match toggle_update(&kind) {
                            Some(update) => {
                                let code = format!("{setter}({update})");
                                start = Some(Statement::Code(code.clone()));
                                if active {
                                    end = Some(Statement::Code(code));
                                }
                            }
                            None => wiring.note_lossy(format!(
                                "{on} toggles {}, which is not a boolean or a choice of two, so it was left out.",
                                toggle.name
                            )),
                        }
                    }
                }
                // Every screen change is handled above.
                _ => {}
            }

            if let Some(start) = start {
                let uses: Vec<String> = match &start {
                    Statement::Callback(name) => vec![name.clone()],
                    Statement::Code(_) => handler.iter().cloned().collect(),
                };
                match slot(trigger) {
                    Slot::Events(begin, finish) => {
                        let list = wiring.handlers.entry(node.id.clone()).or_default();
                        list.push((begin, start));
                        if let (Some(finish), Some(end)) = (finish, end) {
                            list.push((finish, end));
                        }
                    }
                    Slot::Key(shortcut) => {
                        let (condition, prevent_default, typing) = key_condition(&shortcut);
                        wiring.key_typing_guard |= typing;
                        for name in uses {
                            if !wiring.key_uses.contains(&name) {
                                wiring.key_uses.push(name);
                            }
                        }
                        let code = start.code();
                        let found = wiring.keys.iter().position(|k| k.condition == condition);
                        match found {
                            Some(at) => {
                                let key = &mut wiring.keys[at];
                                if !key.statements.contains(&code) {
                                    key.statements.push(code);
                                }
                            }
                            None => wiring.keys.push(KeyHandler {
                                condition,
                                prevent_default,
                                statements: vec![code],
                            }),
                        }
                    }
                    Slot::Delay(delay_ms) => wiring.delays.push(DelayHandler {
                        delay_ms,
                        statements: vec![start.code()],
                        uses,
                    }),
                }
            }
            wiring.interactions.push(ExportInteraction {
                node_id: node.id.clone(),
                interaction: interaction.clone(),
                summary,
                handler,
            });
        }
    }
    let instance_targets: Vec<String> = wiring
        .refs
        .keys()
        .filter_map(|target| scope.by_id.get(target))
        .filter(|node| node.kind == NodeKind::Instance)
        .map(|node| quote(&node.name))
        .collect();
    for name in instance_targets {
        wiring.note_unverified(format!(
            "{name} is scrolled to with a ref; check that its component passes ref to its element."
        ));
    }
    wiring
}

/// The state that holds an instance's axis or property, made on first
/// use, and what it can hold. `None`, with a note, when the target can't
/// hold it.
fn value_state<'a>(
    wiring: &mut Wiring,
    scope: &Scope<'a>,
    target: &NodeId,
    name: &str,
    on: &str,
    definition: &dyn Fn(&Node) -> Option<&'a ComponentDefinition>,
    reach: &dyn Fn(&NodeId) -> Reach,
) -> Option<(String, ValueKind)> {
    match reach(target) {
        Reach::Written => {}
        Reach::Unwritten => return None,
        Reach::Outside(why) => {
            wiring.note_lossy(format!(
                "{on} changes a layer that {why}, so it does nothing in the export."
            ));
            return None;
        }
    }
    let node = scope.by_id[target];
    let Some(def) = definition(node) else {
        wiring.note_lossy(format!(
            "{on} changes {name} of {}, which is not an instance of a library component, so it was left out.",
            quote(&node.name)
        ));
        return None;
    };
    if matches!(name, "key" | "ref" | "className" | "children") {
        wiring.note_lossy(format!(
            "{on} changes {name}, which the export does not pass to components, so it was left out."
        ));
        return None;
    }
    let Some((kind, type_arg, initial)) = value_shape(def, node, name) else {
        wiring.note_lossy(format!(
            "{on} changes {name}, which {} does not have, so it was left out.",
            def.name
        ));
        return None;
    };
    let key = (target.clone(), name.to_owned());
    let value = match wiring.values.get(&key) {
        Some(value) => value.clone(),
        None => {
            let base = format!(
                "{}{}",
                camel_case(&node.name, "Layer"),
                pascal_case(name, "Value")
            );
            let value = wiring.state(&base, type_arg, initial);
            wiring.values.insert(key, value.clone());
            value
        }
    };
    Some((value, kind))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_match_their_shortcut() {
        assert_eq!(
            key_condition("Escape"),
            ("event.key === \"Escape\"".to_owned(), false, false)
        );
        assert_eq!(
            key_condition("Mod+K"),
            (
                "(event.metaKey || event.ctrlKey) && event.key.toLowerCase() === \"k\"".to_owned(),
                true,
                false
            )
        );
        assert_eq!(
            key_condition("k"),
            (
                "event.key.toLowerCase() === \"k\" && !isTyping(event)".to_owned(),
                false,
                true
            )
        );
        assert_eq!(
            key_condition("Shift+Enter"),
            (
                "event.shiftKey && event.key === \"Enter\"".to_owned(),
                false,
                false
            )
        );
    }

    #[test]
    fn short_key_names_become_keyboard_keys() {
        let (condition, prevent, typing) = key_condition("Space");
        assert_eq!(condition, "event.key === \" \" && !isTyping(event)");
        assert!(!prevent);
        assert!(typing);
        let (condition, prevent, _) = key_condition("Mod+Esc");
        assert_eq!(
            condition,
            "(event.metaKey || event.ctrlKey) && event.key === \"Escape\""
        );
        assert!(prevent);
    }

    #[test]
    fn setters_capitalize_the_value() {
        assert_eq!(setter_name("menuVisible"), "setMenuVisible");
    }
}
