//! Node properties to Tailwind v4 classes.
//!
//! This is a self-contained stand-in for the shared Tailwind mapping
//! (`delight-tailwind`). It turns a node's registered properties into complete,
//! statically detectable class strings for the exported app's theme: values on
//! the default scale become scale classes (`gap-4`, `rounded-lg`, `text-sm`),
//! color tokens become theme classes (`bg-primary`), other tokens reference
//! their custom property (`gap-(--space-6)`), and anything else becomes an
//! exact arbitrary value. Nothing is rounded. Breakpoint keys (`md:gap`)
//! become breakpoint classes (`md:gap-6`). Wave 2 can swap in the shared
//! mapper through [`ClassMapper`].

use crate::names::{css_var_name, fmt_num};
use delight_protocol::{
    BREAKPOINTS, Library, Node, NodeKind, NumberValue, PropKey, PropValue, Shadow, TokenRef, Unit,
    Variable, VariableId, VariableType,
};
use std::collections::BTreeMap;

/// What a mapper needs to know besides the node itself.
pub struct MapContext<'a> {
    pub library: &'a Library,
    /// Some child is absolutely positioned, so this node must be its
    /// containing block.
    pub has_absolute_children: bool,
}

/// Classes for one node, the token bindings they use, and anything that
/// could not be expressed.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MappedClasses {
    pub classes: Vec<String>,
    pub bindings: Vec<(PropKey, VariableId)>,
    pub notes: Vec<String>,
}

/// Turns node properties into class names.
pub trait ClassMapper {
    fn node_classes(&self, node: &Node, cx: &MapContext<'_>) -> MappedClasses;
}

/// The built-in mapper for a Tailwind v4 app with the default scale.
#[derive(Clone, Copy, Debug, Default)]
pub struct TailwindClasses;

impl ClassMapper for TailwindClasses {
    fn node_classes(&self, node: &Node, cx: &MapContext<'_>) -> MappedClasses {
        let mut out = MappedClasses::default();
        // Group by breakpoint: base first, then sm, md, lg, xl, 2xl.
        let mut groups: Vec<BTreeMap<&str, &PropValue>> =
            vec![BTreeMap::new(); 1 + BREAKPOINTS.len()];
        for (key, value) in &node.props {
            if !key.is_valid() {
                out.notes.push(format!(
                    "Layer \u{201c}{}\u{201d} has an unknown property {} that was left out.",
                    node.name,
                    key.as_str()
                ));
                continue;
            }
            if let PropValue::Token(token) = value {
                out.bindings.push((key.clone(), token.variable_id.clone()));
            }
            let index = match key.breakpoint() {
                None => 0,
                Some(bp) => match BREAKPOINTS.iter().position(|(name, _)| *name == bp) {
                    Some(i) => i + 1,
                    None => continue,
                },
            };
            groups[index].insert(key.base(), value);
        }
        let absolute = node.props.iter().any(|(key, value)| {
            key.base() == "position"
                && matches!(value, PropValue::String(s) if s.value == "absolute")
        });
        let shape = string_prop(node.props.get(&PropKey::new("shapeType")));
        let mut emit = Emit {
            library: cx.library,
            node,
            notes: &mut out.notes,
            classes: Vec::new(),
        };
        if cx.has_absolute_children && !absolute {
            emit.classes.push("relative".to_owned());
        }
        if node.kind == NodeKind::Shape && shape == Some("ellipse") {
            emit.classes.push("rounded-full".to_owned());
        }
        for (index, props) in groups.iter().enumerate() {
            if props.is_empty() {
                continue;
            }
            let start = emit.classes.len();
            emit.group(props, index > 0, absolute, shape);
            if index > 0 {
                let prefix = BREAKPOINTS[index - 1].0;
                for class in &mut emit.classes[start..] {
                    *class = format!("{prefix}:{class}");
                }
            }
        }
        let mut seen = std::collections::BTreeSet::new();
        out.classes = emit
            .classes
            .into_iter()
            .filter(|class| seen.insert(class.clone()))
            .collect();
        out
    }
}

fn string_prop(value: Option<&PropValue>) -> Option<&str> {
    match value {
        Some(PropValue::String(s)) => Some(s.value.as_str()),
        _ => None,
    }
}

/// An arbitrary value inside `[...]`: spaces become underscores.
pub fn arbitrary(value: &str) -> String {
    value.trim().replace(' ', "_")
}

/// A CSS length such as `16px`, `1.5rem` or `50%`.
pub fn css_number(value: &NumberValue) -> String {
    let n = fmt_num(value.value);
    match value.unit {
        Unit::None => n,
        Unit::Px => format!("{n}px"),
        Unit::Rem => format!("{n}rem"),
        Unit::Em => format!("{n}em"),
        Unit::Percent => format!("{n}%"),
        Unit::Deg => format!("{n}deg"),
        Unit::Ms => format!("{n}ms"),
    }
}

/// A CSS `box-shadow` value for a list of shadows. A color bound to a token
/// becomes that token's custom property, so it follows the chosen mode; the
/// literal color is used when the token isn't in the library.
pub fn css_shadows(shadows: &[Shadow], library: &Library) -> String {
    if shadows.is_empty() {
        return "none".to_owned();
    }
    shadows
        .iter()
        .map(|s| {
            let inset = if s.inset { "inset " } else { "" };
            let color = s
                .color_token
                .as_ref()
                .and_then(|t| library.variables.iter().find(|v| v.id == t.variable_id))
                .map(|v| format!("var(--{})", css_var_name(&v.css_name)))
                .unwrap_or_else(|| s.color.trim().to_owned());
            format!(
                "{inset}{}px {}px {}px {}px {}",
                fmt_num(s.x),
                fmt_num(s.y),
                fmt_num(s.blur),
                fmt_num(s.spread),
                color
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn px_of(value: &NumberValue) -> Option<f64> {
    match value.unit {
        Unit::Px | Unit::None => Some(value.value),
        Unit::Rem => Some(value.value * 16.0),
        _ => None,
    }
}

struct Emit<'a, 'n> {
    library: &'a Library,
    node: &'a Node,
    notes: &'n mut Vec<String>,
    classes: Vec<String>,
}

impl<'a> Emit<'a, '_> {
    fn push(&mut self, class: Option<String>) {
        if let Some(class) = class {
            self.classes.push(class);
        }
    }

    fn variable(&mut self, token: &TokenRef) -> Option<&'a Variable> {
        let library: &'a Library = self.library;
        let found = library.variables.iter().find(|v| v.id == token.variable_id);
        if found.is_none() {
            self.notes.push(format!(
                "Layer \u{201c}{}\u{201d} is bound to a missing token {}; that value was left out.",
                self.node.name,
                token.variable_id.as_str()
            ));
        }
        found
    }

    fn token_ref(&mut self, prefix: &str, hint: &str, token: &TokenRef) -> Option<String> {
        let var = self.variable(token)?;
        let name = css_var_name(&var.css_name);
        Some(format!("{prefix}-({hint}--{name})"))
    }

    fn mismatch(&mut self, key: &str) -> Option<String> {
        self.notes.push(format!(
            "Layer \u{201c}{}\u{201d} has a {key} value of the wrong kind; it was left out.",
            self.node.name
        ));
        None
    }

    /// Spacing and sizing utilities on the 4 px scale (`gap-4`, `w-80`).
    fn spacing(&mut self, prefix: &str, value: &PropValue) -> Option<String> {
        match value {
            PropValue::Number(n) => {
                if n.unit == Unit::Percent && n.value == 100.0 {
                    return Some(format!("{prefix}-full"));
                }
                match px_of(n) {
                    Some(0.0) => Some(format!("{prefix}-0")),
                    Some(px) => {
                        // Whole pixels are whole quarter steps of the 4 px scale.
                        if px > 0.0 && (px - px.round()).abs() < 1e-9 {
                            Some(format!("{prefix}-{}", fmt_num(px / 4.0)))
                        } else {
                            Some(format!("{prefix}-[{}px]", fmt_num(px)))
                        }
                    }
                    None => Some(format!("{prefix}-[{}]", css_number(n))),
                }
            }
            PropValue::Token(t) => self.token_ref(prefix, "", t),
            _ => self.mismatch(prefix),
        }
    }

    fn color(&mut self, prefix: &str, value: &PropValue) -> Option<String> {
        match value {
            PropValue::Color(c) => Some(format!("{prefix}-[{}]", arbitrary(&c.value))),
            PropValue::Token(t) => {
                let var = self.variable(t)?;
                let name = css_var_name(&var.css_name);
                if var.value_type == VariableType::Color {
                    Some(format!("{prefix}-{name}"))
                } else {
                    Some(format!("{prefix}-(color:--{name})"))
                }
            }
            _ => self.mismatch(prefix),
        }
    }

    fn property(&mut self, css: &str, value: &PropValue) -> Option<String> {
        match value {
            PropValue::Token(t) => {
                let var = self.variable(t)?;
                Some(format!("[{css}:var(--{})]", css_var_name(&var.css_name)))
            }
            PropValue::Number(n) => Some(format!("[{css}:{}]", css_number(n))),
            PropValue::String(s) => Some(format!("[{css}:{}]", arbitrary(&s.value))),
            _ => self.mismatch(css),
        }
    }

    fn size(&mut self, axis: &str, mode: Option<&PropValue>, size: Option<&PropValue>) {
        match string_prop(mode) {
            Some("fill") => self.classes.push(format!("{axis}-full")),
            Some("hug") => self.classes.push(format!("{axis}-fit")),
            _ => {
                if let Some(value) = size {
                    let class = self.spacing(axis, value);
                    self.push(class);
                }
            }
        }
    }

    fn padding(&mut self, props: &BTreeMap<&str, &PropValue>) {
        let top = props.get("paddingTop").copied();
        let right = props.get("paddingRight").copied();
        let bottom = props.get("paddingBottom").copied();
        let left = props.get("paddingLeft").copied();
        if let (Some(t), Some(r), Some(b), Some(l)) = (top, right, bottom, left)
            && t == r
            && t == b
            && t == l
        {
            let class = self.spacing("p", t);
            self.push(class);
            return;
        }
        for (a, b, both, one, two) in [
            (top, bottom, "py", "pt", "pb"),
            (left, right, "px", "pl", "pr"),
        ] {
            match (a, b) {
                (Some(x), Some(y)) if x == y => {
                    let class = self.spacing(both, x);
                    self.push(class);
                }
                _ => {
                    if let Some(x) = a {
                        let class = self.spacing(one, x);
                        self.push(class);
                    }
                    if let Some(y) = b {
                        let class = self.spacing(two, y);
                        self.push(class);
                    }
                }
            }
        }
    }

    fn border(&mut self, props: &BTreeMap<&str, &PropValue>, at_breakpoint: bool, line: bool) {
        let side = if line { "border-t" } else { "border" };
        let stroke = props.get("stroke").copied();
        let width = props.get("strokeWidth").copied();
        match width {
            Some(PropValue::Number(n)) => {
                let class = match px_of(n) {
                    Some(1.0) => side.to_owned(),
                    Some(px @ (0.0 | 2.0 | 4.0 | 8.0)) => {
                        format!("{side}-{}", fmt_num(px))
                    }
                    Some(px) => format!("{side}-[{}px]", fmt_num(px)),
                    None => format!("{side}-[{}]", css_number(n)),
                };
                self.classes.push(class);
            }
            Some(PropValue::Token(t)) => {
                let class = self.token_ref(side, "length:", t);
                self.push(class);
            }
            Some(_) => {
                self.mismatch("strokeWidth");
            }
            None => {
                if stroke.is_some() && !at_breakpoint {
                    self.classes.push(side.to_owned());
                }
            }
        }
        if let Some(value) = stroke {
            let class = self.color("border", value);
            self.push(class);
        }
    }

    fn radius(&mut self, value: &PropValue) -> Option<String> {
        match value {
            PropValue::Number(n) => {
                if n.unit == Unit::Percent && n.value >= 50.0 {
                    return Some("rounded-full".to_owned());
                }
                let Some(px) = px_of(n) else {
                    return Some(format!("rounded-[{}]", css_number(n)));
                };
                let named = [
                    (0.0, "rounded-none"),
                    (2.0, "rounded-xs"),
                    (4.0, "rounded-sm"),
                    (6.0, "rounded-md"),
                    (8.0, "rounded-lg"),
                    (12.0, "rounded-xl"),
                    (16.0, "rounded-2xl"),
                    (24.0, "rounded-3xl"),
                    (32.0, "rounded-4xl"),
                ];
                if px >= 9999.0 {
                    return Some("rounded-full".to_owned());
                }
                Some(
                    named
                        .iter()
                        .find(|(size, _)| *size == px)
                        .map(|(_, class)| (*class).to_owned())
                        .unwrap_or_else(|| format!("rounded-[{}px]", fmt_num(px))),
                )
            }
            PropValue::Token(t) => self.token_ref("rounded", "", t),
            _ => self.mismatch("radius"),
        }
    }

    fn font_size(&mut self, value: &PropValue) -> Option<String> {
        match value {
            PropValue::Number(n) => {
                let named = [
                    (12.0, "xs"),
                    (14.0, "sm"),
                    (16.0, "base"),
                    (18.0, "lg"),
                    (20.0, "xl"),
                    (24.0, "2xl"),
                    (30.0, "3xl"),
                    (36.0, "4xl"),
                    (48.0, "5xl"),
                    (60.0, "6xl"),
                    (72.0, "7xl"),
                    (96.0, "8xl"),
                    (128.0, "9xl"),
                ];
                if let Some(px) = px_of(n)
                    && let Some((_, name)) = named.iter().find(|(size, _)| *size == px)
                {
                    return Some(format!("text-{name}"));
                }
                Some(format!("text-[length:{}]", css_number(&px_number(n))))
            }
            PropValue::Token(t) => self.token_ref("text", "length:", t),
            _ => self.mismatch("fontSize"),
        }
    }

    fn font_weight(&mut self, value: &PropValue) -> Option<String> {
        match value {
            PropValue::Number(n) => {
                let named = [
                    (100.0, "thin"),
                    (200.0, "extralight"),
                    (300.0, "light"),
                    (400.0, "normal"),
                    (500.0, "medium"),
                    (600.0, "semibold"),
                    (700.0, "bold"),
                    (800.0, "extrabold"),
                    (900.0, "black"),
                ];
                Some(
                    named
                        .iter()
                        .find(|(weight, _)| *weight == n.value)
                        .map(|(_, name)| format!("font-{name}"))
                        .unwrap_or_else(|| format!("font-[{}]", fmt_num(n.value))),
                )
            }
            PropValue::Token(_) => self.property("font-weight", value),
            _ => self.mismatch("fontWeight"),
        }
    }

    fn font_family(&mut self, value: &PropValue) -> Option<String> {
        match value {
            PropValue::String(s) => Some(format!(
                "[font-family:{}]",
                arbitrary(&font_stack(&s.value).replace(", ", ","))
            )),
            PropValue::Token(_) => self.property("font-family", value),
            _ => self.mismatch("fontFamily"),
        }
    }

    fn opacity(&mut self, value: &PropValue, at_breakpoint: bool) -> Option<String> {
        match value {
            PropValue::Number(n) => {
                let percent = if n.unit == Unit::Percent {
                    n.value
                } else {
                    n.value * 100.0
                };
                if percent == 100.0 && !at_breakpoint {
                    return None;
                }
                if (percent - percent.round()).abs() < 1e-9 && (0.0..=100.0).contains(&percent) {
                    Some(format!("opacity-{}", fmt_num(percent)))
                } else {
                    Some(format!("opacity-[{}]", fmt_num(percent / 100.0)))
                }
            }
            PropValue::Token(t) => self.token_ref("opacity", "", t),
            _ => self.mismatch("opacity"),
        }
    }

    fn group(
        &mut self,
        props: &BTreeMap<&str, &PropValue>,
        at_breakpoint: bool,
        absolute: bool,
        shape: Option<&str>,
    ) {
        let get = |key: &str| props.get(key).copied();
        let text = |key: &str| string_prop(props.get(key).copied());

        // Layout.
        match text("position") {
            Some("absolute") => self.classes.push("absolute".to_owned()),
            Some("flow") if at_breakpoint => self.classes.push("static".to_owned()),
            _ => {}
        }
        if absolute {
            if let Some(x) = get("x") {
                let class = self.spacing("left", x);
                self.push(class);
            }
            if let Some(y) = get("y") {
                let class = self.spacing("top", y);
                self.push(class);
            }
        }
        match text("layout") {
            Some("flex") => self.classes.push("flex".to_owned()),
            Some("grid") => self.classes.push("grid".to_owned()),
            Some("none") if at_breakpoint => self.classes.push("block".to_owned()),
            _ => {}
        }
        match text("direction") {
            Some("column") => self.classes.push("flex-col".to_owned()),
            Some("row") if at_breakpoint => self.classes.push("flex-row".to_owned()),
            _ => {}
        }
        match get("wrap") {
            Some(PropValue::Bool(b)) if b.value => self.classes.push("flex-wrap".to_owned()),
            Some(PropValue::Bool(_)) if at_breakpoint => {
                self.classes.push("flex-nowrap".to_owned())
            }
            _ => {}
        }
        for (key, prefix) in [("gap", "gap"), ("rowGap", "gap-y"), ("columnGap", "gap-x")] {
            if let Some(value) = get(key) {
                let class = self.spacing(prefix, value);
                self.push(class);
            }
        }
        self.padding(props);
        if let Some(value) = text("alignItems") {
            self.classes.push(format!("items-{value}"));
        }
        if let Some(value) = text("justifyContent") {
            self.classes.push(format!("justify-{value}"));
        }
        for (key, prefix, css) in [
            ("gridColumns", "grid-cols", "grid-template-columns"),
            ("gridRows", "grid-rows", "grid-template-rows"),
        ] {
            match get(key) {
                Some(PropValue::Number(n)) if n.value >= 1.0 && n.value.fract() == 0.0 => {
                    self.classes.push(format!("{prefix}-{}", fmt_num(n.value)))
                }
                Some(PropValue::Token(t)) => {
                    if let Some(var) = self.variable(t) {
                        let name = css_var_name(&var.css_name);
                        self.classes
                            .push(format!("[{css}:repeat(var(--{name}),minmax(0,1fr))]"));
                    }
                }
                Some(_) => {
                    self.mismatch(key);
                }
                None => {}
            }
        }
        match get("clip") {
            Some(PropValue::Bool(b)) if b.value => self.classes.push("overflow-hidden".to_owned()),
            Some(PropValue::Bool(_)) if at_breakpoint => {
                self.classes.push("overflow-visible".to_owned())
            }
            _ => {}
        }

        // Geometry.
        self.size("w", get("widthMode"), get("width"));
        self.size("h", get("heightMode"), get("height"));
        for (key, prefix) in [
            ("minWidth", "min-w"),
            ("maxWidth", "max-w"),
            ("minHeight", "min-h"),
            ("maxHeight", "max-h"),
        ] {
            if let Some(value) = get(key) {
                let class = self.spacing(prefix, value);
                self.push(class);
            }
        }
        if let Some(PropValue::Number(n)) = get("rotation")
            && n.value != 0.0
        {
            let class = if n.value.fract() == 0.0 && n.value > 0.0 {
                format!("rotate-{}", fmt_num(n.value))
            } else {
                format!("rotate-[{}deg]", fmt_num(n.value))
            };
            self.classes.push(class);
        }

        // Appearance.
        if let Some(value) = get("fill") {
            let class = self.color("bg", value);
            self.push(class);
        }
        if get("stroke").is_some() || get("strokeWidth").is_some() {
            self.border(props, at_breakpoint, shape == Some("line"));
        }
        if shape != Some("ellipse")
            && let Some(value) = get("radius")
        {
            let class = self.radius(value);
            self.push(class);
        }
        if let Some(value) = get("opacity") {
            let class = self.opacity(value, at_breakpoint);
            self.push(class);
        }
        match get("shadow") {
            Some(PropValue::Shadows(s)) if s.value.is_empty() => {
                self.classes.push("shadow-none".to_owned())
            }
            Some(PropValue::Shadows(s)) => self.classes.push(format!(
                "shadow-[{}]",
                arbitrary(&css_shadows(&s.value, self.library).replace(", ", ","))
            )),
            Some(PropValue::Token(t)) => {
                let class = self.token_ref("shadow", "", t);
                self.push(class);
            }
            Some(_) => {
                self.mismatch("shadow");
            }
            None => {}
        }

        // Text.
        if let Some(value) = get("textStyle") {
            if let PropValue::Token(t) = value {
                if let Some(var) = self.variable(t) {
                    let name = css_var_name(&var.css_name);
                    self.classes.extend([
                        format!("[font-family:var(--{name}-font-family)]"),
                        format!("[font-weight:var(--{name}-font-weight)]"),
                        format!("text-(length:--{name}-font-size)"),
                        format!("leading-(--{name}-line-height)"),
                        format!("tracking-(--{name}-letter-spacing)"),
                    ]);
                }
            } else {
                self.mismatch("textStyle");
            }
        }
        if let Some(value) = get("fontFamily") {
            let class = self.font_family(value);
            self.push(class);
        }
        if let Some(value) = get("fontSize") {
            let class = self.font_size(value);
            self.push(class);
        }
        if let Some(value) = get("fontWeight") {
            let class = self.font_weight(value);
            self.push(class);
        }
        if let Some(value) = get("lineHeight") {
            let class = match value {
                PropValue::Number(n) if n.unit == Unit::None && n.value == 1.0 => {
                    Some("leading-none".to_owned())
                }
                PropValue::Number(n) => Some(format!("leading-[{}]", css_number(n))),
                PropValue::Token(t) => self.token_ref("leading", "", t),
                _ => self.mismatch("lineHeight"),
            };
            self.push(class);
        }
        if let Some(value) = get("letterSpacing") {
            let class = match value {
                PropValue::Number(n) if n.value == 0.0 => Some("tracking-normal".to_owned()),
                PropValue::Number(n) => {
                    let n = if n.unit == Unit::None {
                        px_number(n)
                    } else {
                        n.clone()
                    };
                    Some(format!("tracking-[{}]", css_number(&n)))
                }
                PropValue::Token(t) => self.token_ref("tracking", "", t),
                _ => self.mismatch("letterSpacing"),
            };
            self.push(class);
        }
        if let Some(value) = get("color") {
            let class = self.color("text", value);
            self.push(class);
        }
        if let Some(value) = text("textAlign") {
            self.classes.push(format!("text-{value}"));
        }
        match text("textWrap") {
            Some("wrap") => self.classes.push("text-wrap".to_owned()),
            Some("nowrap") => self.classes.push("text-nowrap".to_owned()),
            Some("balance") => self.classes.push("text-balance".to_owned()),
            Some("truncate") => self.classes.push("truncate".to_owned()),
            _ => {}
        }

        // Images.
        if let Some(value) = text("objectFit") {
            self.classes.push(format!("object-{value}"));
        }
        if let Some(value) = text("objectPosition") {
            let keywords = ["center", "top", "bottom", "left", "right"];
            let parts: Vec<&str> = value.split_whitespace().collect();
            if !parts.is_empty() && parts.iter().all(|p| keywords.contains(p)) {
                self.classes.push(format!("object-{}", parts.join("-")));
            } else {
                self.classes.push(format!("object-[{}]", arbitrary(value)));
            }
        }
    }
}

/// A number with no unit read as pixels.
fn px_number(n: &NumberValue) -> NumberValue {
    if n.unit == Unit::None {
        NumberValue {
            value: n.value,
            unit: Unit::Px,
        }
    } else {
        n.clone()
    }
}

/// A CSS font stack: family names with spaces are quoted, generic families
/// are not.
pub fn font_stack(value: &str) -> String {
    value
        .split(',')
        .map(str::trim)
        .filter(|f| !f.is_empty())
        .map(|family| {
            let bare = family.trim_matches(|c| c == '"' || c == '\'');
            if bare.contains(' ') {
                format!("'{bare}'")
            } else {
                bare.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::{
        ArtboardId, ColorValue, NodeId, StringValue, VariableCollection, VariableTier,
    };

    fn node(props: &[(&str, PropValue)]) -> Node {
        Node {
            id: NodeId::parse("n_test0001").unwrap(),
            artboard_id: ArtboardId::parse("ab_test0001").unwrap(),
            parent_id: None,
            order: "a0".to_owned(),
            kind: NodeKind::Frame,
            name: "Box".to_owned(),
            visible: true,
            locked: false,
            props: props
                .iter()
                .map(|(k, v)| (PropKey::new(*k), v.clone()))
                .collect(),
            instance: None,
            slot: None,
            interactions: Vec::new(),
            last_edited_by: None,
            last_edited_revision: 0,
        }
    }

    fn px(value: f64) -> PropValue {
        PropValue::Number(NumberValue {
            value,
            unit: Unit::Px,
        })
    }

    fn s(value: &str) -> PropValue {
        PropValue::String(StringValue {
            value: value.to_owned(),
        })
    }

    fn library() -> Library {
        let collection = delight_protocol::CollectionId::parse("col_test0001").unwrap();
        let mode = delight_protocol::ModeId::parse("mode_test0001").unwrap();
        let var = |id: &str, css: &str, ty: VariableType| Variable {
            id: VariableId::parse(id).unwrap(),
            collection_id: collection.clone(),
            name: css.trim_start_matches('-').to_owned(),
            value_type: ty,
            tier: VariableTier::Semantic,
            values: BTreeMap::new(),
            css_name: css.to_owned(),
            description: String::new(),
            revision: 1,
        };
        Library {
            revision: 1,
            collections: vec![VariableCollection {
                id: collection.clone(),
                name: "Color".to_owned(),
                modes: vec![delight_protocol::Mode {
                    id: mode.clone(),
                    name: "Light".to_owned(),
                }],
                default_mode_id: mode,
                order: "a0".to_owned(),
            }],
            variables: vec![
                var("var_test0001", "--primary", VariableType::Color),
                var("var_test0002", "--space-6", VariableType::Dimension),
            ],
            components: vec![],
            assets: vec![],
        }
    }

    fn classes(props: &[(&str, PropValue)]) -> Vec<String> {
        let lib = library();
        TailwindClasses
            .node_classes(
                &node(props),
                &MapContext {
                    library: &lib,
                    has_absolute_children: false,
                },
            )
            .classes
    }

    fn token(id: &str) -> PropValue {
        PropValue::Token(TokenRef {
            variable_id: VariableId::parse(id).unwrap(),
        })
    }

    #[test]
    fn layout_and_breakpoints() {
        let out = classes(&[
            ("layout", s("flex")),
            ("direction", s("column")),
            ("md:direction", s("row")),
            ("gap", px(16.0)),
            ("md:gap", px(18.0)),
            ("alignItems", s("start")),
        ]);
        assert_eq!(
            out,
            [
                "flex",
                "flex-col",
                "gap-4",
                "items-start",
                "md:flex-row",
                "md:gap-4.5"
            ]
        );
    }

    #[test]
    fn padding_collapses() {
        assert_eq!(
            classes(&[
                ("paddingTop", px(24.0)),
                ("paddingRight", px(24.0)),
                ("paddingBottom", px(24.0)),
                ("paddingLeft", px(24.0)),
            ]),
            ["p-6"]
        );
        assert_eq!(
            classes(&[
                ("paddingTop", px(8.0)),
                ("paddingBottom", px(8.0)),
                ("paddingLeft", px(12.0)),
            ]),
            ["py-2", "pl-3"]
        );
    }

    #[test]
    fn never_rounds() {
        assert_eq!(classes(&[("gap", px(18.5))]), ["gap-[18.5px]"]);
        assert_eq!(classes(&[("radius", px(10.0))]), ["rounded-[10px]"]);
        assert_eq!(classes(&[("fontSize", px(15.0))]), ["text-[length:15px]"]);
    }

    #[test]
    fn shadow_colors_follow_their_token() {
        let lib = library();
        let shadow = |token: Option<&str>| delight_protocol::Shadow {
            x: 0.0,
            y: 1.0,
            blur: 2.0,
            spread: 0.0,
            color: "#4f46e5".to_owned(),
            color_token: token.map(|id| TokenRef {
                variable_id: VariableId::parse(id).unwrap(),
            }),
            inset: false,
        };
        assert_eq!(
            css_shadows(&[shadow(Some("var_test0001"))], &lib),
            "0px 1px 2px 0px var(--primary)"
        );
        assert_eq!(
            css_shadows(&[shadow(Some("var_test9999"))], &lib),
            "0px 1px 2px 0px #4f46e5"
        );
        assert_eq!(
            css_shadows(&[shadow(None)], &lib),
            "0px 1px 2px 0px #4f46e5"
        );
    }

    #[test]
    fn tokens() {
        assert_eq!(
            classes(&[
                ("fill", token("var_test0001")),
                ("gap", token("var_test0002"))
            ]),
            ["gap-(--space-6)", "bg-primary"]
        );
        let lib = library();
        let mapped = TailwindClasses.node_classes(
            &node(&[("fill", token("var_test9999"))]),
            &MapContext {
                library: &lib,
                has_absolute_children: false,
            },
        );
        assert!(mapped.classes.is_empty());
        assert_eq!(mapped.notes.len(), 1);
        assert_eq!(mapped.bindings.len(), 1);
    }

    #[test]
    fn appearance_and_text() {
        assert_eq!(
            classes(&[
                (
                    "fill",
                    PropValue::Color(ColorValue {
                        value: "oklch(0.5 0.1 200 / 0.5)".to_owned()
                    })
                ),
                (
                    "stroke",
                    PropValue::Color(ColorValue {
                        value: "#e4e4e7".to_owned()
                    })
                ),
                ("radius", px(8.0)),
                (
                    "opacity",
                    PropValue::Number(NumberValue {
                        value: 0.5,
                        unit: Unit::None
                    })
                ),
                ("fontSize", px(14.0)),
                (
                    "fontWeight",
                    PropValue::Number(NumberValue {
                        value: 600.0,
                        unit: Unit::None
                    })
                ),
                ("fontFamily", s("Open Sans, sans-serif")),
                ("textAlign", s("center")),
            ]),
            [
                "bg-[oklch(0.5_0.1_200_/_0.5)]",
                "border",
                "border-[#e4e4e7]",
                "rounded-lg",
                "opacity-50",
                "[font-family:'Open_Sans',sans-serif]",
                "text-sm",
                "font-semibold",
                "text-center",
            ]
        );
    }

    #[test]
    fn sizes() {
        assert_eq!(
            classes(&[
                ("widthMode", s("fill")),
                ("md:widthMode", s("hug")),
                ("height", px(40.0))
            ]),
            ["w-full", "h-10", "md:w-fit"]
        );
        assert_eq!(
            classes(&[("x", px(10.0)), ("y", px(20.0))]),
            Vec::<String>::new()
        );
        assert_eq!(
            classes(&[
                ("position", s("absolute")),
                ("x", px(12.0)),
                ("y", px(-6.0))
            ]),
            ["absolute", "left-3", "top-[-6px]"]
        );
    }
}
