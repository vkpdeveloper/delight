//! What each Tailwind utility means for a Delight layer.
//!
//! [`map_utility`] reads one utility (no variants) against a theme and says
//! which properties it sets, with which values, and what kind of class it is
//! for lint. Utilities Tailwind has but layers do not, such as margins,
//! transitions or rings, are recognized but set nothing.

use crate::classes::ClassKind;
use crate::palette::palette_color;
use crate::syntax::{Value, css_var, parse_value, split_modifier};
use crate::theme::{Namespace, Theme};
use crate::value::{
    color, near, number, parse_color, parse_length, parse_number, plain, px, with_alpha,
};
use delight_protocol::{PropValue, Shadow, ShadowsValue, StringValue, TokenRef, Unit};

/// Why a recognized class still sets no property.
#[derive(Clone, Debug, PartialEq)]
pub enum Refusal {
    /// The class is not a Tailwind class this theme knows.
    Unknown,
    /// A real Tailwind utility with no Delight property, such as `mt-4`.
    NoProperty,
    /// A known utility in a form a property cannot hold, with the reason.
    Unsupported(String),
}

/// The meaning of one utility.
#[derive(Clone, Debug, PartialEq)]
pub struct Mapped {
    pub kind: ClassKind,
    /// The base property keys the utility sets.
    pub keys: Vec<&'static str>,
    pub props: Result<Vec<(&'static str, PropValue)>, Refusal>,
}

impl Mapped {
    fn set(kind: ClassKind, props: Vec<(&'static str, PropValue)>) -> Self {
        Self {
            kind,
            keys: props.iter().map(|(key, _)| *key).collect(),
            props: Ok(props),
        }
    }

    fn unknown() -> Self {
        Self {
            kind: ClassKind::Unknown,
            keys: Vec::new(),
            props: Err(Refusal::Unknown),
        }
    }

    fn no_property(kind: ClassKind) -> Self {
        Self {
            kind,
            keys: Vec::new(),
            props: Err(Refusal::NoProperty),
        }
    }

    fn unsupported(kind: ClassKind, keys: Vec<&'static str>, reason: &str) -> Self {
        Self {
            kind,
            keys,
            props: Err(Refusal::Unsupported(reason.to_owned())),
        }
    }
}

fn string(value: &str) -> PropValue {
    PropValue::String(StringValue {
        value: value.to_owned(),
    })
}

fn boolean(value: bool) -> PropValue {
    PropValue::Bool(delight_protocol::BoolValue { value })
}

fn token(id: &delight_protocol::VariableId) -> PropValue {
    PropValue::Token(TokenRef {
        variable_id: id.clone(),
    })
}

/// Utilities that are a single word or a fixed phrase.
fn static_utility(utility: &str) -> Option<Mapped> {
    use ClassKind::Known;
    let one = |key: &'static str, value: PropValue| Some(Mapped::set(Known, vec![(key, value)]));
    let text = |key: &'static str, value: &str| one(key, string(value));
    match utility {
        "flex" | "inline-flex" => text("layout", "flex"),
        "grid" | "inline-grid" => text("layout", "grid"),
        "block" => text("layout", "none"),
        "flex-row" => text("direction", "row"),
        "flex-col" => text("direction", "column"),
        "flex-wrap" => one("wrap", boolean(true)),
        "flex-nowrap" => one("wrap", boolean(false)),
        "items-start" => text("alignItems", "start"),
        "items-center" => text("alignItems", "center"),
        "items-end" => text("alignItems", "end"),
        "items-stretch" => text("alignItems", "stretch"),
        "items-baseline" => text("alignItems", "baseline"),
        "justify-start" => text("justifyContent", "start"),
        "justify-center" => text("justifyContent", "center"),
        "justify-end" => text("justifyContent", "end"),
        "justify-between" => text("justifyContent", "between"),
        "justify-around" => text("justifyContent", "around"),
        "justify-evenly" => text("justifyContent", "evenly"),
        "overflow-hidden" | "overflow-clip" => one("clip", boolean(true)),
        "overflow-visible" => one("clip", boolean(false)),
        "absolute" => text("position", "absolute"),
        "relative" | "static" => text("position", "flow"),
        "w-full" => text("widthMode", "fill"),
        "w-fit" | "w-auto" => text("widthMode", "hug"),
        "h-full" => text("heightMode", "fill"),
        "h-fit" | "h-auto" => text("heightMode", "hug"),
        "size-full" => Some(Mapped::set(
            Known,
            vec![
                ("widthMode", string("fill")),
                ("heightMode", string("fill")),
            ],
        )),
        "size-fit" | "size-auto" => Some(Mapped::set(
            Known,
            vec![("widthMode", string("hug")), ("heightMode", string("hug"))],
        )),
        "text-left" => text("textAlign", "left"),
        "text-center" => text("textAlign", "center"),
        "text-right" => text("textAlign", "right"),
        "text-justify" => text("textAlign", "justify"),
        "text-wrap" => text("textWrap", "wrap"),
        "text-nowrap" | "whitespace-nowrap" => text("textWrap", "nowrap"),
        "text-balance" => text("textWrap", "balance"),
        "truncate" => text("textWrap", "truncate"),
        "object-cover" => text("objectFit", "cover"),
        "object-contain" => text("objectFit", "contain"),
        "object-fill" => text("objectFit", "fill"),
        "object-none" => text("objectFit", "none"),
        "object-center" => text("objectPosition", "center"),
        "object-top" => text("objectPosition", "top"),
        "object-bottom" => text("objectPosition", "bottom"),
        "object-left" => text("objectPosition", "left"),
        "object-right" => text("objectPosition", "right"),
        "object-left-top" | "object-top-left" => text("objectPosition", "left top"),
        "object-right-top" | "object-top-right" => text("objectPosition", "right top"),
        "object-left-bottom" | "object-bottom-left" => text("objectPosition", "left bottom"),
        "object-right-bottom" | "object-bottom-right" => text("objectPosition", "right bottom"),
        "min-w-full" => one("minWidth", number(100.0, Unit::Percent)),
        "max-w-full" => one("maxWidth", number(100.0, Unit::Percent)),
        "min-h-full" => one("minHeight", number(100.0, Unit::Percent)),
        "max-h-full" => one("maxHeight", number(100.0, Unit::Percent)),
        _ if STATIC_NO_PROPERTY.contains(&utility) => Some(Mapped::no_property(Known)),
        _ => None,
    }
}

/// Single-word Tailwind utilities with no Delight property.
const STATIC_NO_PROPERTY: &[&str] = &[
    "hidden",
    "inline",
    "inline-block",
    "inline-table",
    "contents",
    "flow-root",
    "table",
    "list-item",
    "sr-only",
    "not-sr-only",
    "uppercase",
    "lowercase",
    "capitalize",
    "normal-case",
    "italic",
    "not-italic",
    "underline",
    "overline",
    "line-through",
    "no-underline",
    "antialiased",
    "subpixel-antialiased",
    "grow",
    "shrink",
    "transition",
    "ring",
    "outline",
    "group",
    "peer",
    "isolate",
    "isolation-auto",
    "container",
    "appearance-none",
    "appearance-auto",
    "resize",
    "fixed",
    "sticky",
    "visible",
    "invisible",
    "collapse",
    "flex-row-reverse",
    "flex-col-reverse",
    "flex-wrap-reverse",
    "text-ellipsis",
    "text-clip",
    "text-pretty",
    "text-start",
    "text-end",
    "overflow-auto",
    "overflow-scroll",
    "break-words",
    "break-all",
    "break-keep",
    "shadow-inner",
    "outline-hidden",
    "tabular-nums",
    "lining-nums",
    "oldstyle-nums",
    "proportional-nums",
    "slashed-zero",
    "ordinal",
    "diagonal-fractions",
    "stacked-fractions",
    "normal-nums",
    "box-border",
    "box-content",
    "pointer-events-none",
    "pointer-events-auto",
    "select-none",
    "select-text",
    "select-all",
    "select-auto",
    "items-normal",
    "object-scale-down",
];

/// Functional utility roots, longest first where one is a prefix of another.
const ROOTS: &[&str] = &[
    // Mapped to properties.
    "gap-x",
    "gap-y",
    "gap",
    "px",
    "py",
    "pt",
    "pr",
    "pb",
    "pl",
    "p",
    "min-w",
    "max-w",
    "min-h",
    "max-h",
    "size",
    "w",
    "h",
    "left",
    "top",
    "rotate",
    "bg",
    "border",
    "rounded",
    "opacity",
    "shadow",
    "text",
    "font",
    "leading",
    "tracking",
    "grid-cols",
    "grid-rows",
    "object",
];

/// Roots of Tailwind utilities with no Delight property. Roots whose value
/// is a color are in [`COLOR_ROOTS`] instead.
const NO_PROPERTY_ROOTS: &[&str] = &[
    "m",
    "mx",
    "my",
    "mt",
    "mr",
    "mb",
    "ml",
    "ms",
    "me",
    "ps",
    "pe",
    "space-x",
    "space-y",
    "inset",
    "inset-x",
    "inset-y",
    "right",
    "bottom",
    "start",
    "end",
    "z",
    "order",
    "basis",
    "flex",
    "grow",
    "shrink",
    "self",
    "justify-self",
    "justify-items",
    "justify",
    "items",
    "content",
    "place-items",
    "place-content",
    "place-self",
    "col-span",
    "col-start",
    "col-end",
    "row-span",
    "row-start",
    "row-end",
    "col",
    "row",
    "grid-flow",
    "auto-cols",
    "auto-rows",
    "aspect",
    "cursor",
    "pointer-events",
    "select",
    "outline-offset",
    "ring-offset",
    "transition",
    "duration",
    "ease",
    "delay",
    "animate",
    "underline-offset",
    "line-clamp",
    "list",
    "backdrop-blur",
    "blur",
    "scale",
    "scale-x",
    "scale-y",
    "translate-x",
    "translate-y",
    "rotate-x",
    "rotate-y",
    "skew-x",
    "skew-y",
    "origin",
    "will-change",
    "touch",
    "whitespace",
    "break",
    "overflow",
    "overflow-x",
    "overflow-y",
    "overscroll",
    "scroll-m",
    "scroll-p",
    "snap",
    "columns",
    "indent",
    "align",
    "bg-clip",
    "bg-origin",
    "bg-linear",
    "bg-radial",
    "bg-conic",
    "border-x",
    "border-y",
    "border-t",
    "border-r",
    "border-b",
    "border-l",
    "border-s",
    "border-e",
    "rounded-t",
    "rounded-r",
    "rounded-b",
    "rounded-l",
    "rounded-s",
    "rounded-e",
    "rounded-tl",
    "rounded-tr",
    "rounded-br",
    "rounded-bl",
    "rounded-ss",
    "rounded-se",
    "rounded-ee",
    "rounded-es",
    "stroke-width",
    "inset-shadow",
    "drop-shadow",
    "font-stretch",
    "mask",
    "field-sizing",
    "has",
];

/// Roots of utilities without a Delight property whose value may be a
/// color (`ring-primary`) or a width or keyword (`ring-2`, `outline-none`).
const COLOR_ROOTS: &[&str] = &[
    "ring",
    "outline",
    "fill",
    "stroke",
    "accent",
    "caret",
    "placeholder",
    "decoration",
    "divide",
    "divide-x",
    "divide-y",
    "from",
    "via",
    "to",
];

/// The kind of class a color value makes, and the value.
struct ColorRead {
    kind: ClassKind,
    value: Result<PropValue, String>,
}

/// Reads an opacity modifier: `50` or `[0.37]` or `[37%]`.
fn alpha(modifier: Option<&str>) -> Option<Option<f64>> {
    let Some(modifier) = modifier else {
        return Some(None);
    };
    match parse_value(modifier)? {
        Value::Named(n) => {
            let value = parse_number(&n)?;
            (n.bytes().all(|b| b.is_ascii_digit()) && value <= 100.0).then_some(Some(value / 100.0))
        }
        Value::Arbitrary { hint: None, body } => {
            let n = parse_length(&body)?;
            let value = match n.unit {
                Unit::None => n.value,
                Unit::Percent => n.value / 100.0,
                _ => return None,
            };
            (0.0..=1.0).contains(&value).then_some(Some(value))
        }
        _ => None,
    }
}

const ALPHA_ON_TOKEN: &str = "an opacity modifier on a theme color cannot be stored; bind the color or pick a color token with that opacity";

/// Reads a color value: a theme color, `transparent`, a palette color or an
/// arbitrary color, with an optional opacity modifier.
fn read_color(theme: &Theme, value: &Value, modifier: Option<&str>) -> Option<ColorRead> {
    let alpha = alpha(modifier)?;
    let tokened = |kind: ClassKind, id: &delight_protocol::VariableId| ColorRead {
        kind,
        value: match alpha {
            Some(_) => Err(ALPHA_ON_TOKEN.to_owned()),
            None => Ok(token(id)),
        },
    };
    let literal = |kind: ClassKind, c: &str| ColorRead {
        kind,
        value: Ok(color(match alpha {
            Some(a) => with_alpha(c, a),
            None => c.to_owned(),
        })),
    };
    match value {
        Value::Named(name) => {
            if let Some(entry) = theme.entry(Namespace::Color, name) {
                return match (&entry.token, &entry.value) {
                    (Some(id), _) => Some(tokened(ClassKind::Known, id)),
                    (None, Some(PropValue::Color(c))) => Some(literal(ClassKind::Known, &c.value)),
                    _ => None,
                };
            }
            palette_color(name).map(|c| literal(ClassKind::RawColor, &c))
        }
        Value::Arbitrary { hint, body } => {
            if hint.as_deref().is_some_and(|h| h != "color") {
                return None;
            }
            if let Some(c) = parse_color(body) {
                return Some(literal(ClassKind::RawColor, &c));
            }
            if let Some(name) = css_var(body) {
                let (id, variable) = theme.variable_by_css_name(name)?;
                return (variable.value_type == delight_protocol::VariableType::Color)
                    .then(|| tokened(ClassKind::Arbitrary, id));
            }
            let lower = body.to_ascii_lowercase();
            let color_function = ["rgb", "hsl", "hwb", "lab(", "lch(", "oklab(", "color("]
                .iter()
                .any(|f| lower.starts_with(f));
            (color_function || hint.is_some()).then(|| ColorRead {
                kind: ClassKind::RawColor,
                value: Err("write arbitrary colors as hex or oklch()".to_owned()),
            })
        }
        Value::Var { hint, name } => {
            if hint.as_deref().is_some_and(|h| h != "color") {
                return None;
            }
            let (id, variable) = theme.variable_by_css_name(name)?;
            (variable.value_type == delight_protocol::VariableType::Color)
                .then(|| tokened(ClassKind::Known, id))
        }
    }
}

/// Options for a spacing-like value.
#[derive(Clone, Copy, Default)]
struct Sizing {
    /// `w-1/2`.
    fraction: bool,
    /// `max-w-md` and the other container sizes.
    container: bool,
}

/// The variable a `(--name)` or `[var(--name)]` value names.
fn var_token(theme: &Theme, name: &str) -> Option<PropValue> {
    theme.variable_by_css_name(name).map(|(id, _)| token(id))
}

/// Reads a spacing-like length: a spacing step (`4`, `1.5`), `px`, a named
/// spacing or container token, a fraction, an arbitrary length or a
/// variable.
fn read_length(
    theme: &Theme,
    value: &Value,
    modifier: Option<&str>,
    negative: bool,
    sizing: Sizing,
) -> Option<(ClassKind, PropValue)> {
    let sign = if negative { -1.0 } else { 1.0 };
    if let Some(modifier) = modifier {
        let Value::Named(numerator) = value else {
            return None;
        };
        let integer = |s: &str| s.bytes().all(|b| b.is_ascii_digit()) && !s.is_empty();
        if !sizing.fraction || !integer(numerator.as_str()) || !integer(modifier) {
            return None;
        }
        let (n, d) = (parse_number(numerator)?, parse_number(modifier)?);
        if d == 0.0 {
            return None;
        }
        return Some((
            ClassKind::Known,
            number(sign * n / d * 100.0, Unit::Percent),
        ));
    }
    match value {
        Value::Named(name) => {
            if name == "px" {
                return Some((ClassKind::Known, px(sign)));
            }
            let entry = theme.entry(Namespace::Spacing, name).or_else(|| {
                sizing
                    .container
                    .then(|| theme.entry(Namespace::Container, name))
                    .flatten()
            });
            if let Some(entry) = entry {
                if negative {
                    return match entry.prop_value()? {
                        PropValue::Number(n) => Some((ClassKind::Known, number(-n.value, n.unit))),
                        _ => None,
                    };
                }
                return Some((ClassKind::Known, entry.prop_value()?));
            }
            let steps = parse_number(name)?;
            let quarters = steps * 4.0;
            if steps < 0.0 || !near(quarters, quarters.round()) {
                return None;
            }
            Some((ClassKind::Known, px(sign * steps * theme.spacing_px())))
        }
        Value::Arbitrary { hint, body } => {
            if hint
                .as_deref()
                .is_some_and(|h| h != "length" && h != "percentage")
            {
                return None;
            }
            if let Some(name) = css_var(body) {
                return (!negative)
                    .then(|| var_token(theme, name))
                    .flatten()
                    .map(|t| (ClassKind::Arbitrary, t));
            }
            let n = parse_length(body)?;
            match n.unit {
                Unit::Px | Unit::Rem | Unit::Em | Unit::Percent => {}
                Unit::None if near(n.value, 0.0) => {}
                _ => return None,
            }
            let unit = if n.unit == Unit::None {
                Unit::Px
            } else {
                n.unit
            };
            Some((ClassKind::Arbitrary, number(sign * n.value, unit)))
        }
        Value::Var { hint, name } => {
            if negative || hint.as_deref().is_some_and(|h| h != "length") {
                return None;
            }
            Some((ClassKind::Known, var_token(theme, name)?))
        }
    }
}

/// Reads a value for a theme namespace: a name, an arbitrary value checked
/// by `arbitrary`, or a variable.
fn read_named(
    theme: &Theme,
    ns: Namespace,
    value: &Value,
    arbitrary: impl Fn(&str) -> Option<PropValue>,
) -> Option<(ClassKind, PropValue)> {
    match value {
        Value::Named(name) => Some((ClassKind::Known, theme.entry(ns, name)?.prop_value()?)),
        Value::Arbitrary { body, .. } => {
            if let Some(name) = css_var(body) {
                return Some((ClassKind::Arbitrary, var_token(theme, name)?));
            }
            Some((ClassKind::Arbitrary, arbitrary(body.as_str())?))
        }
        Value::Var { name, .. } => Some((ClassKind::Known, var_token(theme, name)?)),
    }
}

/// An arbitrary length in the given units.
fn length_in(units: &'static [Unit]) -> impl Fn(&str) -> Option<PropValue> {
    move |body: &str| {
        let n = parse_length(body)?;
        units.contains(&n.unit).then_some(PropValue::Number(n))
    }
}

const LENGTH_UNITS: &[Unit] = &[Unit::Px, Unit::Rem, Unit::Em];

/// Parses an arbitrary box shadow list: `0 1px 2px 0 #0000000d`, with
/// commas between shadows and an optional `inset`.
fn parse_shadows(body: &str) -> Option<Vec<Shadow>> {
    let mut list = Vec::new();
    for part in body.split(',') {
        let mut lengths = Vec::new();
        let mut color = None;
        let mut inset = false;
        for word in part.split_whitespace() {
            if word == "inset" {
                inset = true;
            } else if let Some(c) = parse_color(word) {
                color = Some(c);
            } else {
                let n = parse_length(word)?;
                let ok = n.unit == Unit::Px || (n.unit == Unit::None && near(n.value, 0.0));
                if !ok {
                    return None;
                }
                lengths.push(n.value);
            }
        }
        if !(2..=4).contains(&lengths.len()) {
            return None;
        }
        lengths.resize(4, 0.0);
        list.push(Shadow {
            x: lengths[0],
            y: lengths[1],
            blur: lengths[2],
            spread: lengths[3],
            color: color.unwrap_or_else(|| "#000000".to_owned()),
            color_token: None,
            inset,
        });
    }
    Some(list)
}

/// Reads one utility against the theme.
pub fn map_utility(theme: &Theme, utility: &str, negative: bool) -> Mapped {
    if !negative && let Some(mapped) = static_utility(utility) {
        return mapped;
    }
    // The longest root wins, so `border-x-2` is read as `border-x`.
    let root = ROOTS
        .iter()
        .chain(NO_PROPERTY_ROOTS)
        .chain(COLOR_ROOTS)
        .copied()
        .filter(|root| {
            utility
                .strip_prefix(root)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
        })
        .max_by_key(|root| root.len());
    let Some(root) = root else {
        return Mapped::unknown();
    };
    let rest = &utility[root.len()..];
    if rest.is_empty() {
        return functional(theme, root, None, None, negative);
    }
    let (value_text, modifier) = split_modifier(&rest[1..]);
    match parse_value(value_text) {
        Some(value) => functional(theme, root, Some(&value), modifier, negative),
        None => Mapped::unknown(),
    }
}

/// Padding keys per root.
fn padding_keys(root: &str) -> &'static [&'static str] {
    match root {
        "p" => &["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
        "px" => &["paddingRight", "paddingLeft"],
        "py" => &["paddingTop", "paddingBottom"],
        "pt" => &["paddingTop"],
        "pr" => &["paddingRight"],
        "pb" => &["paddingBottom"],
        _ => &["paddingLeft"],
    }
}

fn functional(
    theme: &Theme,
    root: &str,
    value: Option<&Value>,
    modifier: Option<&str>,
    negative: bool,
) -> Mapped {
    use ClassKind::{Arbitrary, Known};
    if NO_PROPERTY_ROOTS.contains(&root) {
        // Negative values are fine here: `-mt-4` is a real class.
        return match value {
            None => Mapped::unknown(),
            Some(Value::Arbitrary { .. }) => Mapped::no_property(Arbitrary),
            Some(_) => Mapped::no_property(Known),
        };
    }
    let negatable = matches!(root, "left" | "top" | "rotate");
    if negative && !negatable {
        return Mapped::unknown();
    }
    if COLOR_ROOTS.contains(&root) {
        let Some(value) = value else {
            return Mapped::unknown();
        };
        return match read_color(theme, value, modifier) {
            Some(read) => Mapped::no_property(read.kind),
            None => match value {
                Value::Arbitrary { .. } => Mapped::no_property(Arbitrary),
                Value::Named(_) if modifier.is_none() => Mapped::no_property(Known),
                _ => Mapped::unknown(),
            },
        };
    }

    // Roots that work bare.
    let Some(value) = value else {
        return match root {
            "border" => Mapped::set(Known, vec![("strokeWidth", px(1.0))]),
            "rounded" => from_entry(theme, Namespace::Radius, "", "radius"),
            "shadow" => from_entry(theme, Namespace::Shadow, "", "shadow"),
            _ => Mapped::unknown(),
        };
    };

    match root {
        "gap" | "gap-x" | "gap-y" | "p" | "px" | "py" | "pt" | "pr" | "pb" | "pl" => {
            let keys: &[&'static str] = match root {
                "gap" => &["gap"],
                "gap-x" => &["columnGap"],
                "gap-y" => &["rowGap"],
                _ => padding_keys(root),
            };
            match read_length(theme, value, modifier, false, Sizing::default()) {
                Some((kind, v)) => {
                    Mapped::set(kind, keys.iter().map(|k| (*k, v.clone())).collect())
                }
                None => Mapped::unknown(),
            }
        }
        "w" | "h" | "size" | "min-w" | "max-w" | "min-h" | "max-h" => {
            let sizing = Sizing {
                fraction: true,
                container: true,
            };
            if let Value::Named(name) = value
                && KEYWORD_SIZES.contains(&name.as_str())
            {
                return Mapped::no_property(Known);
            }
            let Some((kind, v)) = read_length(theme, value, modifier, false, sizing) else {
                return Mapped::unknown();
            };
            let fixed = string("fixed");
            let props = match root {
                "w" => vec![("width", v), ("widthMode", fixed)],
                "h" => vec![("height", v), ("heightMode", fixed)],
                "size" => vec![
                    ("width", v.clone()),
                    ("height", v),
                    ("widthMode", fixed.clone()),
                    ("heightMode", fixed),
                ],
                "min-w" => vec![("minWidth", v)],
                "max-w" => vec![("maxWidth", v)],
                "min-h" => vec![("minHeight", v)],
                _ => vec![("maxHeight", v)],
            };
            Mapped::set(kind, props)
        }
        "left" | "top" => {
            let key = if root == "left" { "x" } else { "y" };
            if matches!(value, Value::Named(n) if n == "auto" || n == "full") {
                return Mapped::no_property(Known);
            }
            match read_length(theme, value, modifier, negative, Sizing::default()) {
                Some((kind, v)) => Mapped::set(kind, vec![(key, v)]),
                None => Mapped::unknown(),
            }
        }
        "rotate" => {
            let sign = if negative { -1.0 } else { 1.0 };
            let read = match value {
                Value::Named(n) if n.bytes().all(|b| b.is_ascii_digit()) => {
                    parse_number(n).map(|d| (Known, number(sign * d, Unit::Deg)))
                }
                Value::Arbitrary { hint: None, body } => parse_length(body)
                    .filter(|n| n.unit == Unit::Deg)
                    .map(|n| (Arbitrary, number(sign * n.value, Unit::Deg))),
                _ => None,
            };
            match (read, modifier) {
                (Some((kind, v)), None) => Mapped::set(kind, vec![("rotation", v)]),
                _ => Mapped::unknown(),
            }
        }
        "bg" => {
            if let Value::Named(name) = value
                && BG_KEYWORDS.contains(&name.as_str())
            {
                return Mapped::no_property(Known);
            }
            if matches!(value, Value::Arbitrary { .. })
                && read_color(theme, value, modifier).is_none()
            {
                // `bg-[url(...)]` and other background images.
                return Mapped::no_property(Arbitrary);
            }
            color_prop(theme, value, modifier, "fill")
        }
        "border" => {
            match value {
                Value::Named(name) if BORDER_STYLES.contains(&name.as_str()) => {
                    return Mapped::no_property(Known);
                }
                Value::Named(name) if name.bytes().all(|b| b.is_ascii_digit()) => {
                    return match (parse_number(name), modifier) {
                        (Some(w), None) => Mapped::set(Known, vec![("strokeWidth", px(w))]),
                        _ => Mapped::unknown(),
                    };
                }
                Value::Arbitrary { hint, body }
                    if hint.as_deref() == Some("length")
                        || (hint.is_none() && length_in(LENGTH_UNITS)(body.as_str()).is_some()) =>
                {
                    return match (length_in(LENGTH_UNITS)(body.as_str()), modifier) {
                        (Some(w), None) => Mapped::set(Arbitrary, vec![("strokeWidth", w)]),
                        _ => Mapped::unknown(),
                    };
                }
                Value::Var {
                    hint: Some(hint),
                    name,
                } if hint == "length" => {
                    return match var_token(theme, name) {
                        Some(t) => Mapped::set(Known, vec![("strokeWidth", t)]),
                        None => Mapped::unknown(),
                    };
                }
                _ => {}
            }
            color_prop(theme, value, modifier, "stroke")
        }
        "rounded" => single(
            read_named(theme, Namespace::Radius, value, length_in(LENGTH_UNITS)),
            modifier,
            "radius",
        ),
        "opacity" => {
            let read = match value {
                Value::Named(n) => alpha(Some(n.as_str())).flatten().map(|a| (Known, plain(a))),
                Value::Arbitrary { body, .. } => parse_length(body).and_then(|n| match n.unit {
                    Unit::None => Some((Arbitrary, plain(n.value))),
                    Unit::Percent => Some((Arbitrary, plain(n.value / 100.0))),
                    _ => None,
                }),
                Value::Var { name, .. } => var_token(theme, name).map(|t| (Known, t)),
            };
            single(read, modifier, "opacity")
        }
        "shadow" => {
            if let Value::Named(name) = value
                && theme.entry(Namespace::Shadow, name).is_some()
            {
                return from_entry(theme, Namespace::Shadow, name, "shadow");
            }
            if let Value::Arbitrary { hint: None, body } = value
                && let Some(list) = parse_shadows(body)
            {
                return match modifier {
                    None => Mapped::set(
                        Arbitrary,
                        vec![("shadow", PropValue::Shadows(ShadowsValue { value: list }))],
                    ),
                    Some(_) => Mapped::unknown(),
                };
            }
            if let Value::Var { hint: None, name } = value
                && let Some((id, v)) = theme.variable_by_css_name(name)
                && v.value_type == delight_protocol::VariableType::Shadow
            {
                return Mapped::set(Known, vec![("shadow", token(id))]);
            }
            // A shadow color, such as `shadow-primary/20`.
            match read_color(theme, value, modifier) {
                Some(read) => Mapped::no_property(read.kind),
                None => Mapped::unknown(),
            }
        }
        "text" => text_utility(theme, value, modifier),
        "font" => {
            let read = match value {
                Value::Named(name) => theme
                    .entry(Namespace::Font, name)
                    .and_then(|e| e.prop_value())
                    .map(|v| ("fontFamily", Known, v))
                    .or_else(|| {
                        theme
                            .entry(Namespace::FontWeight, name)
                            .and_then(|e| e.prop_value())
                            .map(|v| ("fontWeight", Known, v))
                    }),
                Value::Arbitrary { hint, body } => match hint.as_deref() {
                    None | Some("number") | Some("weight") if parse_number(body).is_some() => {
                        parse_number(body).map(|w| ("fontWeight", Arbitrary, plain(w)))
                    }
                    None | Some("family-name") => {
                        Some(("fontFamily", Arbitrary, string(body.trim())))
                    }
                    _ => None,
                },
                Value::Var { hint, name } => {
                    let key = match hint.as_deref() {
                        Some("number") | Some("weight") => "fontWeight",
                        None | Some("family-name") => "fontFamily",
                        _ => return Mapped::unknown(),
                    };
                    var_token(theme, name).map(|t| (key, Known, t))
                }
            };
            match (read, modifier) {
                (Some((key, kind, v)), None) => Mapped::set(kind, vec![(key, v)]),
                _ => Mapped::unknown(),
            }
        }
        "leading" => {
            let read = match value {
                Value::Named(name) if theme.entry(Namespace::Leading, name).is_none() => {
                    read_length(theme, value, None, false, Sizing::default())
                        .filter(|(_, v)| matches!(v, PropValue::Number(_)))
                        .filter(|_| parse_number(name).is_some())
                }
                _ => read_named(theme, Namespace::Leading, value, |body| {
                    let n = parse_length(body)?;
                    matches!(n.unit, Unit::None | Unit::Px | Unit::Rem | Unit::Em)
                        .then_some(PropValue::Number(n))
                }),
            };
            single(read, modifier, "lineHeight")
        }
        "tracking" => single(
            read_named(theme, Namespace::Tracking, value, length_in(LENGTH_UNITS)),
            modifier,
            "letterSpacing",
        ),
        "grid-cols" | "grid-rows" => {
            let key = if root == "grid-cols" {
                "gridColumns"
            } else {
                "gridRows"
            };
            match value {
                Value::Named(n) if n.bytes().all(|b| b.is_ascii_digit()) => {
                    match (parse_number(n), modifier) {
                        (Some(count), None) if count >= 1.0 => {
                            Mapped::set(Known, vec![(key, plain(count))])
                        }
                        _ => Mapped::unknown(),
                    }
                }
                Value::Named(n) if n == "none" || n == "subgrid" => Mapped::no_property(Known),
                Value::Arbitrary { .. } => Mapped::no_property(Arbitrary),
                Value::Var { .. } => Mapped::no_property(Known),
                Value::Named(_) => Mapped::unknown(),
            }
        }
        "object" => match (value, modifier) {
            (Value::Arbitrary { hint: None, body }, None) => {
                Mapped::set(Arbitrary, vec![("objectPosition", string(body.trim()))])
            }
            _ => Mapped::unknown(),
        },
        _ => Mapped::unknown(),
    }
}

/// Size keywords that set no Delight property (`w-screen`, `max-w-none`).
const KEYWORD_SIZES: &[&str] = &[
    "auto", "min", "max", "fit", "screen", "svw", "lvw", "dvw", "svh", "lvh", "dvh", "none",
    "prose", "full", "lh",
];

const BG_KEYWORDS: &[&str] = &[
    "none",
    "fixed",
    "local",
    "scroll",
    "center",
    "top",
    "bottom",
    "left",
    "right",
    "cover",
    "contain",
    "auto",
    "repeat",
    "no-repeat",
    "repeat-x",
    "repeat-y",
    "repeat-round",
    "repeat-space",
];

const BORDER_STYLES: &[&str] = &["solid", "dashed", "dotted", "double", "hidden", "none"];

/// A one-key result from a read, refusing a modifier.
fn single(
    read: Option<(ClassKind, PropValue)>,
    modifier: Option<&str>,
    key: &'static str,
) -> Mapped {
    match (read, modifier) {
        (Some((kind, v)), None) => Mapped::set(kind, vec![(key, v)]),
        _ => Mapped::unknown(),
    }
}

/// A class that names a theme entry directly.
fn from_entry(theme: &Theme, ns: Namespace, name: &str, key: &'static str) -> Mapped {
    match theme.entry(ns, name).and_then(|e| e.prop_value()) {
        Some(v) => Mapped::set(ClassKind::Known, vec![(key, v)]),
        None => Mapped::unknown(),
    }
}

fn color_prop(theme: &Theme, value: &Value, modifier: Option<&str>, key: &'static str) -> Mapped {
    match read_color(theme, value, modifier) {
        Some(ColorRead { kind, value: Ok(v) }) => Mapped::set(kind, vec![(key, v)]),
        Some(ColorRead {
            kind,
            value: Err(reason),
        }) => Mapped::unsupported(kind, vec![key], &reason),
        None => Mapped::unknown(),
    }
}

/// `text-*`: a type style, a font size (with an optional `/line-height`) or
/// a text color.
fn text_utility(theme: &Theme, value: &Value, modifier: Option<&str>) -> Mapped {
    use ClassKind::{Arbitrary, Known};
    let size: Option<(ClassKind, Vec<(&'static str, PropValue)>)> = match value {
        Value::Named(name) => theme.entry(Namespace::Text, name).map(|entry| {
            if entry.typography {
                let v = entry.prop_value();
                (Known, v.map(|v| vec![("textStyle", v)]).unwrap_or_default())
            } else {
                let mut props = Vec::new();
                if let Some(v) = entry.prop_value() {
                    props.push(("fontSize", v));
                }
                if let Some(line_height) = &entry.line_height {
                    props.push(("lineHeight", line_height.clone()));
                }
                (Known, props)
            }
        }),
        Value::Arbitrary { hint, body } => {
            if hint.as_deref().is_some_and(|h| h != "length") {
                None
            } else if let Some(v) =
                length_in(&[Unit::Px, Unit::Rem, Unit::Em, Unit::Percent])(body.as_str())
            {
                Some((Arbitrary, vec![("fontSize", v)]))
            } else if hint.is_some() {
                css_var(body)
                    .and_then(|name| var_token(theme, name))
                    .map(|t| (Arbitrary, vec![("fontSize", t)]))
            } else {
                None
            }
        }
        Value::Var {
            hint: Some(hint),
            name,
        } if hint == "length" => var_token(theme, name).map(|t| (Known, vec![("fontSize", t)])),
        Value::Var { .. } => None,
    };

    let Some((kind, mut props)) = size else {
        return color_prop(theme, value, modifier, "color");
    };
    if props.is_empty() {
        return Mapped::unknown();
    }
    let Some(modifier) = modifier else {
        return Mapped::set(kind, props);
    };
    if props.iter().any(|(key, _)| *key == "textStyle") {
        return Mapped::unsupported(
            kind,
            vec!["textStyle"],
            "a type style sets its own line height; use leading-* to change it",
        );
    }
    let Some(line) = parse_value(modifier) else {
        return Mapped::unknown();
    };
    let line_height = match &line {
        Value::Named(name) => theme
            .entry(Namespace::Leading, name)
            .and_then(|e| e.prop_value())
            .or_else(|| {
                read_length(theme, &line, None, false, Sizing::default())
                    .filter(|_| parse_number(name).is_some())
                    .map(|(_, v)| v)
            }),
        Value::Arbitrary { body, .. } => parse_length(body)
            .filter(|n| matches!(n.unit, Unit::None | Unit::Px | Unit::Rem | Unit::Em))
            .map(PropValue::Number),
        Value::Var { name, .. } => var_token(theme, name),
    };
    let Some(line_height) = line_height else {
        return Mapped::unknown();
    };
    props.retain(|(key, _)| *key != "lineHeight");
    props.push(("lineHeight", line_height));
    Mapped::set(kind, props)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_longest_root_wins() {
        let theme = Theme::default();
        assert_eq!(
            map_utility(&theme, "border-x-2", false),
            Mapped::no_property(ClassKind::Known)
        );
        assert_eq!(
            map_utility(&theme, "border-2", false).props,
            Ok(vec![("strokeWidth", px(2.0))])
        );
    }

    #[test]
    fn reads_a_shadow_list() {
        let list = parse_shadows("0 1px 2px 0 #0000000d, inset 0 0 0 1px #ffffff").unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[1].inset);
        assert_eq!(list[1].spread, 1.0);
    }
}
