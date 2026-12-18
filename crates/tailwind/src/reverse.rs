//! Properties to classes.
//!
//! [`prop_to_class`] finds the class for one property, and
//! [`props_to_classes`] writes a whole node as one static class string.
//! A literal becomes a named class only when the theme resolves that class
//! to exactly the same value: `16px` is `gap-4` on a 4 px spacing scale and
//! has no named class on a 5 px one. Values are never rounded to a nearby
//! class; the nearest classes come back as options instead.

use crate::classes::{PropMap, class_to_props};
use crate::palette::palette_name;
use crate::theme::{Namespace, Theme, ThemeEntry};
use crate::value::{fmt_length, fmt_num, near, normalize_color, to_class_text, to_px};
use delight_protocol::{
    BREAKPOINTS, NumberValue, PROPERTIES, PropKey, PropValue, Shadow, Unit, VariableId,
};
use serde::{Deserialize, Serialize};

/// The class for one property value.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ClassMatch {
    /// One class sets exactly this value.
    Exact { class: String },
    /// Several classes set exactly this value; the caller or the person
    /// picks one. Sorted.
    Ambiguous { candidates: Vec<String> },
    /// No named class sets this value. `nearest` are the named classes just
    /// below and above it, and `arbitrary` is a class with the exact value,
    /// when Tailwind can write one.
    Unsupported {
        nearest: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        arbitrary: Option<String>,
    },
    /// The property is not styled with classes (`content`, `alt`, `tag`),
    /// or this value needs no class (`widthMode: fixed`).
    NoClass,
}

/// A property whose class needs a decision.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unresolved {
    pub key: PropKey,
    pub result: ClassMatch,
}

/// What [`props_to_classes`] returns.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassesResult {
    /// A complete static class string. An ambiguous property uses its first
    /// candidate and an unsupported one its arbitrary class, when there is
    /// one; both are also listed in `unresolved`.
    pub classes: String,
    pub unresolved: Vec<Unresolved>,
}

/// Whether two property values are the same, ignoring floating point noise
/// and the spelling of colors.
pub fn same_value(a: &PropValue, b: &PropValue) -> bool {
    match (a, b) {
        (PropValue::Number(a), PropValue::Number(b)) => same_number(a, b),
        (PropValue::Color(a), PropValue::Color(b)) => {
            normalize_color(&a.value) == normalize_color(&b.value)
        }
        (PropValue::Shadows(a), PropValue::Shadows(b)) => {
            a.value.len() == b.value.len()
                && a.value.iter().zip(&b.value).all(|(a, b)| same_shadow(a, b))
        }
        _ => a == b,
    }
}

fn same_number(a: &NumberValue, b: &NumberValue) -> bool {
    if a.unit == b.unit {
        return near(a.value, b.value);
    }
    matches!((to_px(a), to_px(b)), (Some(a), Some(b)) if near(a, b))
}

fn same_shadow(a: &Shadow, b: &Shadow) -> bool {
    near(a.x, b.x)
        && near(a.y, b.y)
        && near(a.blur, b.blur)
        && near(a.spread, b.spread)
        && a.inset == b.inset
        && normalize_color(&a.color) == normalize_color(&b.color)
        && a.color_token == b.color_token
}

/// The conventional spacing steps, for suggesting nearby classes.
const STEPS: &[f64] = &[
    0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0, 14.0,
    16.0, 20.0, 24.0, 28.0, 32.0, 36.0, 40.0, 44.0, 48.0, 52.0, 56.0, 60.0, 64.0, 72.0, 80.0, 96.0,
];

/// A class name: `root-name`, or `root` for the bare name.
fn class(root: &str, name: &str) -> String {
    if name.is_empty() {
        root.to_owned()
    } else {
        format!("{root}-{name}")
    }
}

/// The result for a list of classes that each set the value exactly.
fn found(mut candidates: Vec<String>) -> Option<ClassMatch> {
    candidates.sort();
    candidates.dedup();
    match candidates.len() {
        0 => None,
        1 => Some(ClassMatch::Exact {
            class: candidates.remove(0),
        }),
        _ => Some(ClassMatch::Ambiguous { candidates }),
    }
}

fn unsupported(nearest: Vec<String>, arbitrary: Option<String>) -> ClassMatch {
    ClassMatch::Unsupported { nearest, arbitrary }
}

/// The names just below and just above `target` in `(value, name)` pairs.
fn nearest(options: &[(f64, String)], target: f64) -> Vec<String> {
    let below = options
        .iter()
        .filter(|(v, _)| *v < target && !near(*v, target))
        .max_by(|a, b| a.0.total_cmp(&b.0));
    let above = options
        .iter()
        .filter(|(v, _)| *v > target && !near(*v, target))
        .min_by(|a, b| a.0.total_cmp(&b.0));
    below
        .into_iter()
        .chain(above)
        .map(|(_, n)| n.clone())
        .collect()
}

/// The arbitrary class for a number: `root-[18px]`.
fn arbitrary_number(root: &str, n: &NumberValue) -> String {
    format!("{root}-[{}]", fmt_length(n))
}

/// Entries of a namespace that literals may be written as, with their
/// values.
fn matchable(theme: &Theme, ns: Namespace) -> impl Iterator<Item = (&str, &ThemeEntry, PropValue)> {
    theme
        .entries(ns)
        .filter(|(_, entry)| entry.matchable && !entry.typography)
        .filter_map(|(name, entry)| Some((name, entry, entry.value.clone()?)))
}

/// Matches a literal against the named entries of a namespace, comparing
/// with `same_value`, and suggests the nearest by `measure` when none match.
fn match_named(
    theme: &Theme,
    ns: Namespace,
    root: &str,
    value: &PropValue,
    measure: impl Fn(&PropValue) -> Option<f64>,
    arbitrary: Option<String>,
) -> ClassMatch {
    let exact: Vec<String> = matchable(theme, ns)
        .filter(|(_, _, v)| same_value(v, value))
        .map(|(name, _, _)| class(root, name))
        .collect();
    if let Some(result) = found(exact) {
        return result;
    }
    let options: Vec<(f64, String)> = matchable(theme, ns)
        .filter_map(|(name, _, v)| Some((measure(&v)?, class(root, name))))
        .collect();
    let near_list = measure(value)
        .map(|target| nearest(&options, target))
        .unwrap_or_default();
    unsupported(near_list, arbitrary)
}

/// A number in pixels, or as written for numbers without a length unit.
fn px_of(value: &PropValue) -> Option<f64> {
    match value {
        PropValue::Number(n) => to_px(n),
        _ => None,
    }
}

fn plain_of(value: &PropValue) -> Option<f64> {
    match value {
        PropValue::Number(n) if n.unit == Unit::None => Some(n.value),
        _ => None,
    }
}

/// What kind of class family a property belongs to.
enum ClassFamily {
    /// Spacing steps and spacing tokens: `gap-4`, `p-card`. `sizes` adds
    /// fractions and container sizes; `negative` allows `-left-4`.
    Spacing {
        root: &'static str,
        sizes: bool,
        negative: bool,
    },
    Color(&'static str),
    StrokeWidth,
    Radius,
    Shadow,
    Opacity,
    Rotation,
    Count(&'static str),
    FontFamily,
    FontWeight,
    FontSize,
    LineHeight,
    LetterSpacing,
    TextStyle,
    /// Strings with one class each.
    Words(&'static [(&'static str, &'static str)]),
    Bool(&'static str, &'static str),
    ObjectPosition,
    /// Not styled with classes.
    Unstyled,
}

fn family(base: &str) -> ClassFamily {
    use ClassFamily::*;
    let spacing = |root, sizes, negative| Spacing {
        root,
        sizes,
        negative,
    };
    match base {
        "x" => spacing("left", false, true),
        "y" => spacing("top", false, true),
        "width" => spacing("w", true, false),
        "height" => spacing("h", true, false),
        "minWidth" => spacing("min-w", true, false),
        "maxWidth" => spacing("max-w", true, false),
        "minHeight" => spacing("min-h", true, false),
        "maxHeight" => spacing("max-h", true, false),
        "gap" => spacing("gap", false, false),
        "rowGap" => spacing("gap-y", false, false),
        "columnGap" => spacing("gap-x", false, false),
        "paddingTop" => spacing("pt", false, false),
        "paddingRight" => spacing("pr", false, false),
        "paddingBottom" => spacing("pb", false, false),
        "paddingLeft" => spacing("pl", false, false),
        "widthMode" => Words(&[("fill", "w-full"), ("hug", "w-fit"), ("fixed", "")]),
        "heightMode" => Words(&[("fill", "h-full"), ("hug", "h-fit"), ("fixed", "")]),
        "rotation" => Rotation,
        "position" => Words(&[("flow", "relative"), ("absolute", "absolute")]),
        "layout" => Words(&[("none", "block"), ("flex", "flex"), ("grid", "grid")]),
        "direction" => Words(&[("row", "flex-row"), ("column", "flex-col")]),
        "wrap" => Bool("flex-wrap", "flex-nowrap"),
        "alignItems" => Words(&[
            ("start", "items-start"),
            ("center", "items-center"),
            ("end", "items-end"),
            ("stretch", "items-stretch"),
            ("baseline", "items-baseline"),
        ]),
        "justifyContent" => Words(&[
            ("start", "justify-start"),
            ("center", "justify-center"),
            ("end", "justify-end"),
            ("between", "justify-between"),
            ("around", "justify-around"),
            ("evenly", "justify-evenly"),
        ]),
        "gridColumns" => Count("grid-cols"),
        "gridRows" => Count("grid-rows"),
        "clip" => Bool("overflow-hidden", "overflow-visible"),
        "fill" => Color("bg"),
        "stroke" => Color("border"),
        "color" => Color("text"),
        "strokeWidth" => StrokeWidth,
        "radius" => Radius,
        "opacity" => Opacity,
        "shadow" => Shadow,
        "fontFamily" => FontFamily,
        "fontWeight" => FontWeight,
        "fontSize" => FontSize,
        "lineHeight" => LineHeight,
        "letterSpacing" => LetterSpacing,
        "textAlign" => Words(&[
            ("left", "text-left"),
            ("center", "text-center"),
            ("right", "text-right"),
            ("justify", "text-justify"),
        ]),
        "textWrap" => Words(&[
            ("wrap", "text-wrap"),
            ("nowrap", "text-nowrap"),
            ("balance", "text-balance"),
            ("truncate", "truncate"),
        ]),
        "textStyle" => TextStyle,
        "objectFit" => Words(&[
            ("cover", "object-cover"),
            ("contain", "object-contain"),
            ("fill", "object-fill"),
            ("none", "object-none"),
        ]),
        "objectPosition" => ObjectPosition,
        _ => Unstyled,
    }
}

const OBJECT_POSITIONS: &[(&str, &str)] = &[
    ("center", "object-center"),
    ("top", "object-top"),
    ("bottom", "object-bottom"),
    ("left", "object-left"),
    ("right", "object-right"),
    ("left top", "object-left-top"),
    ("right top", "object-right-top"),
    ("left bottom", "object-left-bottom"),
    ("right bottom", "object-right-bottom"),
];

/// The class for a token binding.
fn token_class(theme: &Theme, base: &str, id: &VariableId) -> ClassMatch {
    let Some(variable) = theme.variable(id) else {
        return unsupported(Vec::new(), None);
    };
    let allowed = delight_protocol::property_spec(base)
        .is_some_and(|spec| spec.tokens.contains(&variable.value_type));
    if !allowed {
        return unsupported(Vec::new(), None);
    }
    let css = &variable.css_name;
    let named = |ns: Namespace, root: &str| {
        theme.token_name(ns, id).map(|name| ClassMatch::Exact {
            class: class(root, name),
        })
    };
    let by_var = |root: &str, hint: &str| ClassMatch::Exact {
        class: format!("{root}-({hint}{css})"),
    };
    match family(base) {
        ClassFamily::Spacing { root, sizes, .. } => named(Namespace::Spacing, root)
            .or_else(|| sizes.then(|| named(Namespace::Container, root)).flatten())
            .unwrap_or_else(|| by_var(root, "")),
        ClassFamily::Color(root) => {
            named(Namespace::Color, root).unwrap_or_else(|| by_var(root, ""))
        }
        ClassFamily::StrokeWidth => by_var("border", "length:"),
        ClassFamily::Radius => {
            named(Namespace::Radius, "rounded").unwrap_or_else(|| by_var("rounded", ""))
        }
        ClassFamily::Shadow => {
            named(Namespace::Shadow, "shadow").unwrap_or_else(|| by_var("shadow", ""))
        }
        ClassFamily::Opacity => by_var("opacity", ""),
        ClassFamily::FontFamily => {
            named(Namespace::Font, "font").unwrap_or_else(|| by_var("font", "family-name:"))
        }
        ClassFamily::FontWeight => {
            named(Namespace::FontWeight, "font").unwrap_or_else(|| by_var("font", "number:"))
        }
        ClassFamily::FontSize => theme
            .entries(Namespace::Text)
            .find(|(_, entry)| entry.token.as_ref() == Some(id) && !entry.typography)
            .map(|(name, _)| ClassMatch::Exact {
                class: class("text", name),
            })
            .unwrap_or_else(|| by_var("text", "length:")),
        ClassFamily::LineHeight => {
            named(Namespace::Leading, "leading").unwrap_or_else(|| by_var("leading", ""))
        }
        ClassFamily::LetterSpacing => {
            named(Namespace::Tracking, "tracking").unwrap_or_else(|| by_var("tracking", ""))
        }
        ClassFamily::TextStyle => theme
            .entries(Namespace::Text)
            .find(|(_, entry)| entry.token.as_ref() == Some(id) && entry.typography)
            .map(|(name, _)| ClassMatch::Exact {
                class: class("text", name),
            })
            .unwrap_or_else(|| unsupported(Vec::new(), None)),
        _ => unsupported(Vec::new(), None),
    }
}

/// Spacing-like literals: steps of the spacing scale, `px`, spacing and
/// container tokens, and fractions for sizes.
fn spacing_class(
    theme: &Theme,
    root: &str,
    sizes: bool,
    negative_ok: bool,
    n: &NumberValue,
) -> ClassMatch {
    let arbitrary = Some(arbitrary_number(root, n));
    if n.unit == Unit::Percent {
        if !sizes || n.value <= 0.0 {
            return unsupported(Vec::new(), arbitrary);
        }
        if near(n.value, 100.0) {
            return match root {
                "w" | "h" => unsupported(vec![format!("{root}-full")], arbitrary),
                _ => ClassMatch::Exact {
                    class: format!("{root}-full"),
                },
            };
        }
        for d in 2..=12u32 {
            for k in 1..d {
                if near(f64::from(k) / f64::from(d) * 100.0, n.value) {
                    return ClassMatch::Exact {
                        class: format!("{root}-{k}/{d}"),
                    };
                }
            }
        }
        return unsupported(Vec::new(), arbitrary);
    }
    let Some(value) = to_px(n) else {
        return unsupported(Vec::new(), arbitrary.filter(|_| n.unit == Unit::Em));
    };
    if value < 0.0 && !negative_ok {
        return unsupported(Vec::new(), None);
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let magnitude = value.abs();
    let step = theme.spacing_px();
    let mut candidates = Vec::new();

    if near(magnitude, 1.0) {
        candidates.push(format!("{sign}{root}-px"));
    } else {
        let steps = magnitude / step;
        let quarters = steps * 4.0;
        if near(quarters, quarters.round()) {
            let name = fmt_num(quarters.round() / 4.0);
            if theme.entry(Namespace::Spacing, &name).is_none() {
                candidates.push(format!("{sign}{root}-{name}"));
            }
        }
    }
    if sign.is_empty() {
        let mut namespaces = vec![Namespace::Spacing];
        if sizes {
            namespaces.push(Namespace::Container);
        }
        for ns in namespaces {
            for (name, _, v) in matchable(theme, ns) {
                if px_of(&v).is_some_and(|v| near(v, magnitude)) {
                    candidates.push(class(root, name));
                }
            }
        }
    }
    if let Some(result) = found(candidates) {
        return result;
    }
    let options: Vec<(f64, String)> = STEPS
        .iter()
        .filter(|s| theme.entry(Namespace::Spacing, &fmt_num(**s)).is_none())
        .map(|s| (s * step, format!("{sign}{root}-{}", fmt_num(*s))))
        .collect();
    unsupported(nearest(&options, magnitude), arbitrary)
}

fn color_class(theme: &Theme, root: &str, value: &PropValue) -> ClassMatch {
    let PropValue::Color(c) = value else {
        return unsupported(Vec::new(), None);
    };
    let normal = normalize_color(&c.value);
    let mut candidates: Vec<String> = matchable(theme, Namespace::Color)
        .filter(|(_, _, v)| same_value(v, value))
        .map(|(name, _, _)| class(root, name))
        .collect();
    if let Some(name) = palette_name(&normal)
        && theme.entry(Namespace::Color, &name).is_none()
    {
        candidates.push(class(root, &name));
    }
    found(candidates).unwrap_or_else(|| {
        unsupported(
            Vec::new(),
            Some(format!("{root}-[{}]", to_class_text(&normal))),
        )
    })
}

fn shadow_text(list: &[Shadow]) -> String {
    let length = |v: f64| {
        if near(v, 0.0) {
            "0".to_owned()
        } else {
            format!("{}px", fmt_num(v))
        }
    };
    list.iter()
        .map(|s| {
            let inset = if s.inset { "inset_" } else { "" };
            format!(
                "{inset}{}_{}_{}_{}_{}",
                length(s.x),
                length(s.y),
                length(s.blur),
                length(s.spread),
                to_class_text(&normalize_color(&s.color))
            )
        })
        .collect::<Vec<_>>()
        .join(",")
}

/// The class for one literal or token on a base key.
fn base_class(theme: &Theme, base: &str, value: &PropValue) -> ClassMatch {
    if let PropValue::Token(token) = value {
        return token_class(theme, base, &token.variable_id);
    }
    let none = || unsupported(Vec::new(), None);
    let number = match value {
        PropValue::Number(n) => Some(n),
        _ => None,
    };
    match family(base) {
        ClassFamily::Unstyled => ClassMatch::NoClass,
        ClassFamily::Spacing {
            root,
            sizes,
            negative,
        } => match number {
            Some(n) => spacing_class(theme, root, sizes, negative, n),
            None => none(),
        },
        ClassFamily::Color(root) => color_class(theme, root, value),
        ClassFamily::Words(table) => {
            let PropValue::String(s) = value else {
                return none();
            };
            match table.iter().find(|(word, _)| *word == s.value) {
                Some((_, "")) => ClassMatch::NoClass,
                Some((_, class)) => ClassMatch::Exact {
                    class: (*class).to_owned(),
                },
                None => none(),
            }
        }
        ClassFamily::Bool(yes, no) => match value {
            PropValue::Bool(b) => ClassMatch::Exact {
                class: (if b.value { yes } else { no }).to_owned(),
            },
            _ => none(),
        },
        ClassFamily::ObjectPosition => {
            let PropValue::String(s) = value else {
                return none();
            };
            let text = s.value.trim();
            match OBJECT_POSITIONS.iter().find(|(word, _)| *word == text) {
                Some((_, class)) => ClassMatch::Exact {
                    class: (*class).to_owned(),
                },
                None if text.is_empty() => none(),
                None => unsupported(
                    Vec::new(),
                    Some(format!("object-[{}]", to_class_text(text))),
                ),
            }
        }
        ClassFamily::StrokeWidth => {
            let Some(n) = number else { return none() };
            let Some(width) = to_px(n) else {
                return unsupported(
                    Vec::new(),
                    (n.unit == Unit::Em).then(|| arbitrary_number("border", n)),
                );
            };
            let name = |w: f64| {
                if near(w, 1.0) {
                    "border".to_owned()
                } else {
                    format!("border-{}", fmt_num(w))
                }
            };
            if width < 0.0 {
                return none();
            }
            if near(width, width.round()) {
                return ClassMatch::Exact {
                    class: name(width.round()),
                };
            }
            unsupported(
                vec![name(width.floor()), name(width.ceil())],
                Some(arbitrary_number("border", n)),
            )
        }
        ClassFamily::Radius => {
            let arbitrary = number
                .filter(|n| to_px(n).is_some() || n.unit == Unit::Em)
                .map(|n| arbitrary_number("rounded", n));
            match_named(theme, Namespace::Radius, "rounded", value, px_of, arbitrary)
        }
        ClassFamily::Shadow => {
            let PropValue::Shadows(list) = value else {
                return none();
            };
            // A class can only carry a literal color, so a shadow whose color
            // is bound to a variable has no arbitrary class.
            let literal = list.value.iter().all(|s| s.color_token.is_none());
            let arbitrary = (literal && !list.value.is_empty())
                .then(|| format!("shadow-[{}]", shadow_text(&list.value)));
            match_named(
                theme,
                Namespace::Shadow,
                "shadow",
                value,
                |_| None,
                arbitrary,
            )
        }
        ClassFamily::Opacity => {
            let Some(v) = plain_of(value) else {
                return none();
            };
            if !(0.0..=1.0).contains(&v) {
                return none();
            }
            let percent = v * 100.0;
            if near(percent, percent.round()) {
                return ClassMatch::Exact {
                    class: format!("opacity-{}", fmt_num(percent.round())),
                };
            }
            unsupported(
                vec![
                    format!("opacity-{}", fmt_num(percent.floor())),
                    format!("opacity-{}", fmt_num(percent.ceil())),
                ],
                Some(format!("opacity-[{}]", fmt_num(v))),
            )
        }
        ClassFamily::Rotation => {
            let Some(n) = number.filter(|n| n.unit == Unit::Deg) else {
                return none();
            };
            let name = |d: f64| {
                if d < 0.0 {
                    format!("-rotate-{}", fmt_num(-d))
                } else {
                    format!("rotate-{}", fmt_num(d))
                }
            };
            if near(n.value, n.value.round()) {
                return ClassMatch::Exact {
                    class: name(n.value.round()),
                };
            }
            let arbitrary = if n.value < 0.0 {
                format!("-rotate-[{}deg]", fmt_num(-n.value))
            } else {
                format!("rotate-[{}deg]", fmt_num(n.value))
            };
            unsupported(
                vec![name(n.value.floor()), name(n.value.ceil())],
                Some(arbitrary),
            )
        }
        ClassFamily::Count(root) => match plain_of(value) {
            Some(v) if v >= 1.0 && near(v, v.round()) => ClassMatch::Exact {
                class: format!("{root}-{}", fmt_num(v.round())),
            },
            _ => none(),
        },
        ClassFamily::FontFamily => {
            let PropValue::String(s) = value else {
                return none();
            };
            let arbitrary = (!s.value.trim().is_empty())
                .then(|| format!("font-[{}]", to_class_text(s.value.trim())));
            match_named(theme, Namespace::Font, "font", value, |_| None, arbitrary)
        }
        ClassFamily::FontWeight => {
            let Some(v) = plain_of(value) else {
                return none();
            };
            match_named(
                theme,
                Namespace::FontWeight,
                "font",
                value,
                plain_of,
                Some(format!("font-[{}]", fmt_num(v))),
            )
        }
        ClassFamily::FontSize => {
            let Some(n) = number else { return none() };
            let arbitrary = (to_px(n).is_some() || matches!(n.unit, Unit::Em | Unit::Percent))
                .then(|| arbitrary_number("text", n));
            match_named(theme, Namespace::Text, "text", value, px_of, arbitrary)
        }
        ClassFamily::LineHeight => {
            let Some(n) = number else { return none() };
            match n.unit {
                Unit::None => match_named(
                    theme,
                    Namespace::Leading,
                    "leading",
                    value,
                    plain_of,
                    Some(arbitrary_number("leading", n)),
                ),
                Unit::Px | Unit::Rem => {
                    let named = matchable(theme, Namespace::Leading)
                        .filter(|(_, _, v)| same_value(v, value))
                        .map(|(name, _, _)| class("leading", name))
                        .collect::<Vec<_>>();
                    match (
                        found(named),
                        spacing_class(theme, "leading", false, false, n),
                    ) {
                        (Some(ClassMatch::Exact { class: a }), ClassMatch::Exact { class: b }) => {
                            found(vec![a, b]).unwrap_or(ClassMatch::NoClass)
                        }
                        (Some(m), _) => m,
                        (None, spacing) => spacing,
                    }
                }
                Unit::Em => unsupported(Vec::new(), Some(arbitrary_number("leading", n))),
                _ => none(),
            }
        }
        ClassFamily::LetterSpacing => {
            let Some(n) = number else { return none() };
            let unit = n.unit;
            let measure = move |v: &PropValue| match v {
                PropValue::Number(m) if m.unit == unit => Some(m.value),
                _ => None,
            };
            let arbitrary = matches!(n.unit, Unit::Em | Unit::Px | Unit::Rem)
                .then(|| arbitrary_number("tracking", n));
            match_named(
                theme,
                Namespace::Tracking,
                "tracking",
                value,
                measure,
                arbitrary,
            )
        }
        ClassFamily::TextStyle => none(),
    }
}

/// Adds a breakpoint prefix to every class in a result.
fn with_prefix(result: ClassMatch, breakpoint: Option<&str>) -> ClassMatch {
    let Some(bp) = breakpoint else {
        return result;
    };
    let add = |class: String| format!("{bp}:{class}");
    match result {
        ClassMatch::Exact { class } => ClassMatch::Exact { class: add(class) },
        ClassMatch::Ambiguous { candidates } => ClassMatch::Ambiguous {
            candidates: candidates.into_iter().map(add).collect(),
        },
        ClassMatch::Unsupported { nearest, arbitrary } => ClassMatch::Unsupported {
            nearest: nearest.into_iter().map(add).collect(),
            arbitrary: arbitrary.map(add),
        },
        ClassMatch::NoClass => ClassMatch::NoClass,
    }
}

/// The class for one property. `original` is the class the node had for
/// this property, kept when it still sets exactly this value.
pub fn prop_to_class(
    key: &PropKey,
    value: &PropValue,
    theme: &Theme,
    original: Option<&str>,
) -> ClassMatch {
    if let Some(original) = original
        && let Ok(set) = class_to_props(original, theme)
        && let [(k, v)] = set.as_slice()
        && k == key
        && same_value(v, value)
    {
        return ClassMatch::Exact {
            class: original.to_owned(),
        };
    }
    if key.spec().is_none() {
        return unsupported(Vec::new(), None);
    }
    with_prefix(base_class(theme, key.base(), value), key.breakpoint())
}

/// Where a key sorts: registry order, then the base key before breakpoints
/// from small to large.
fn key_order(key: &PropKey) -> (usize, usize) {
    let index = PROPERTIES
        .iter()
        .position(|spec| spec.key == key.base())
        .unwrap_or(usize::MAX);
    let bp = key.breakpoint().map_or(0, |bp| {
        BREAKPOINTS
            .iter()
            .position(|(name, _)| *name == bp)
            .map_or(usize::MAX, |i| i + 1)
    });
    (index, bp)
}

/// One planned class: the key it stands for and the class.
struct Planned {
    key: PropKey,
    class: String,
    /// Whether the class was kept from the original class string.
    kept: bool,
}

const PADDING: [&str; 4] = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
const PADDING_ROOTS: [&str; 4] = ["pt", "pr", "pb", "pl"];

/// The value part of a computed padding class (`2` in `md:pt-2`).
fn padding_suffix<'a>(class: &'a str, bp: Option<&str>, root: &str) -> Option<&'a str> {
    let class = match bp {
        Some(bp) => class.strip_prefix(bp)?.strip_prefix(':')?,
        None => class,
    };
    class.strip_prefix(root)?.strip_prefix('-')
}

/// Joins `pt`/`pr`/`pb`/`pl` with equal values into `p`, `px` and `py`.
fn compress_padding(plan: &mut Vec<Planned>) {
    let mut breakpoints: Vec<Option<String>> = vec![None];
    breakpoints.extend(BREAKPOINTS.iter().map(|(name, _)| Some((*name).to_owned())));
    for bp in breakpoints {
        let bp = bp.as_deref();
        let key_for = |base: &str| match bp {
            Some(bp) => PropKey::new(format!("{bp}:{base}")),
            None => PropKey::new(base),
        };
        let mut index = [None; 4];
        let mut suffix: [Option<String>; 4] = Default::default();
        for (side, (base, root)) in PADDING.iter().zip(PADDING_ROOTS).enumerate() {
            let key = key_for(base);
            if let Some(i) = plan.iter().position(|p| p.key == key && !p.kept)
                && let Some(s) = padding_suffix(&plan[i].class, bp, root)
            {
                index[side] = Some(i);
                suffix[side] = Some(s.to_owned());
            }
        }
        let prefix = bp.map(|bp| format!("{bp}:")).unwrap_or_default();
        let mut remove = Vec::new();
        let all_same = suffix.iter().all(|s| s.is_some() && *s == suffix[0]);
        if all_same {
            let (Some(first), Some(s)) = (index[0], &suffix[0]) else {
                continue;
            };
            plan[first].class = format!("{prefix}p-{s}");
            remove.extend(index[1..].iter().flatten());
        } else {
            for (a, b, root) in [(1, 3, "px"), (0, 2, "py")] {
                if let (Some(ia), Some(ib), Some(sa)) = (index[a], index[b], &suffix[a])
                    && suffix[b].as_ref() == Some(sa)
                {
                    plan[ia].class = format!("{prefix}{root}-{sa}");
                    remove.push(ib);
                }
            }
        }
        remove.sort_unstable();
        for i in remove.into_iter().rev() {
            plan.remove(i);
        }
    }
}

/// Writes a node's properties as one static class string. `original` is
/// the class string the node had; its classes are kept wherever they still
/// set exactly the node's values, so a choice the author made between equal
/// classes survives.
pub fn props_to_classes(props: &PropMap, theme: &Theme, original: Option<&str>) -> ClassesResult {
    // Original classes whose every property still matches.
    let mut kept: Vec<(String, Vec<PropKey>)> = Vec::new();
    for class in original.unwrap_or("").split_whitespace() {
        let Ok(set) = class_to_props(class, theme) else {
            continue;
        };
        let matches = !set.is_empty()
            && set
                .iter()
                .all(|(k, v)| props.get(k).is_some_and(|have| same_value(have, v)));
        if matches {
            kept.push((class.to_owned(), set.into_iter().map(|(k, _)| k).collect()));
        }
    }

    let mut keys: Vec<&PropKey> = props.keys().collect();
    keys.sort_by_key(|key| key_order(key));

    let mut plan = Vec::new();
    let mut unresolved = Vec::new();
    for key in keys {
        let value = &props[key];
        if let Some((class, _)) = kept.iter().rev().find(|(_, keys)| keys.contains(key)) {
            plan.push(Planned {
                key: key.clone(),
                class: class.clone(),
                kept: true,
            });
            continue;
        }
        let result = prop_to_class(key, value, theme, None);
        let class = match &result {
            ClassMatch::Exact { class } => Some(class.clone()),
            ClassMatch::Ambiguous { candidates } => candidates.first().cloned(),
            ClassMatch::Unsupported { arbitrary, .. } => arbitrary.clone(),
            ClassMatch::NoClass => None,
        };
        if !matches!(result, ClassMatch::Exact { .. } | ClassMatch::NoClass) {
            unresolved.push(Unresolved {
                key: key.clone(),
                result,
            });
        }
        if let Some(class) = class {
            plan.push(Planned {
                key: key.clone(),
                class,
                kept: false,
            });
        }
    }

    compress_padding(&mut plan);

    // Drop a class whose property an earlier class already sets to the
    // same value, such as the line height `text-sm` brings with it.
    let mut set_so_far = PropMap::new();
    let mut classes: Vec<String> = Vec::new();
    for planned in plan {
        if classes.contains(&planned.class) {
            continue;
        }
        if !planned.kept
            && let Some(have) = set_so_far.get(&planned.key)
            && same_value(have, &props[&planned.key])
        {
            unresolved.retain(|u| u.key != planned.key);
            continue;
        }
        if let Ok(set) = class_to_props(&planned.class, theme) {
            set_so_far.extend(set);
        }
        classes.push(planned.class);
    }

    ClassesResult {
        classes: classes.join(" "),
        unresolved,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value::px;

    #[test]
    fn sixteen_pixels_is_gap_4_on_the_default_scale() {
        let theme = Theme::default();
        assert_eq!(
            prop_to_class(&PropKey::new("gap"), &px(16.0), &theme, None),
            ClassMatch::Exact {
                class: "gap-4".to_owned()
            }
        );
    }

    #[test]
    fn padding_is_joined() {
        let theme = Theme::default();
        let mut props = PropMap::new();
        for (side, value) in PADDING.iter().zip([8.0, 16.0, 8.0, 16.0]) {
            props.insert(PropKey::new(*side), px(value));
        }
        assert_eq!(props_to_classes(&props, &theme, None).classes, "py-2 px-4");
    }
}
