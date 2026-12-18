//! Fix suggestions: which variants fit a restyled instance, and how fixes
//! are labeled.
//!
//! A fix is offered only when the library has something that fits. When
//! more than one variant fits a color (primary and informational blue, say),
//! every fitting variant is offered as an alternative and none is preferred:
//! lint never guesses which meaning the author intended.

use crate::classes::{ClassInfo, ClassResolver, ClassValue, split_classes};
use crate::color::Oklch;
use crate::index::{LibraryIndex, Modes, number_px};
use delight_protocol::{ComponentDefinition, PropKey, PropValue, SuggestedFix};
use std::collections::BTreeMap;

/// Descriptions of fixes that are equally plausible start with this. The
/// issue list never applies such a fix without a person or agent choosing
/// it.
pub const ALTERNATIVE_PREFIX: &str = "Alternative: ";

/// Hues closer than this (in degrees) count as the same color family.
pub const SAME_HUE_DEGREES: f64 = 30.0;

/// The most variant combinations offered for one finding.
const MAX_COMBINATIONS: usize = 6;

/// The fix an issue list may apply without asking: the first suggestion,
/// unless the suggestions are alternatives.
pub fn safe_fix(suggestions: &[SuggestedFix]) -> Option<&SuggestedFix> {
    let first = suggestions.first()?;
    (!first.description.starts_with(ALTERNATIVE_PREFIX)).then_some(first)
}

/// Marks every fix as an alternative when there is more than one way to
/// fix the same thing.
pub fn as_alternatives(mut fixes: Vec<SuggestedFix>) -> Vec<SuggestedFix> {
    if fixes.len() > 1 {
        for fix in &mut fixes {
            if !fix.description.starts_with(ALTERNATIVE_PREFIX) {
                fix.description = format!("{ALTERNATIVE_PREFIX}{}", fix.description);
            }
        }
    }
    fixes
}

/// One resolved style value.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StyleValue {
    Color(Oklch),
    /// A length in pixels.
    Length(f64),
}

/// Resolved values per registry property (base keys).
pub type Style = BTreeMap<&'static str, StyleValue>;

const COLOR_PROPS: [&str; 3] = ["fill", "color", "stroke"];

/// The resting-state style that a list of classes produces.
pub fn style_from_classes(classes: &[ClassInfo], index: &LibraryIndex<'_>, modes: &Modes) -> Style {
    let mut style = Style::new();
    for class in classes.iter().filter(|class| class.is_base()) {
        let value = match &class.value {
            ClassValue::Theme(token) => index.theme_color(token, modes).map(StyleValue::Color),
            ClassValue::Palette { color, .. } => Some(StyleValue::Color(*color)),
            ClassValue::Arbitrary {
                color: Some(color), ..
            } => Some(StyleValue::Color(*color)),
            ClassValue::Arbitrary { px: Some(px), .. } | ClassValue::Length(px) => {
                Some(StyleValue::Length(*px))
            }
            _ => None,
        };
        let Some(value) = value else { continue };
        for prop in &class.props {
            let fits = match value {
                StyleValue::Color(_) => COLOR_PROPS.contains(prop),
                StyleValue::Length(_) => !COLOR_PROPS.contains(prop),
            };
            if fits {
                style.insert(*prop, value);
            }
        }
    }
    style
}

/// The style a node's local properties produce (base keys only).
pub fn style_from_props(
    props: &BTreeMap<PropKey, PropValue>,
    index: &LibraryIndex<'_>,
    modes: &Modes,
) -> Style {
    let mut style = Style::new();
    for (key, value) in props {
        if key.breakpoint().is_some() {
            continue;
        }
        let Some(spec) = key.spec() else { continue };
        let resolved = match value {
            PropValue::Color(color) => {
                crate::color::parse_color(&color.value).map(StyleValue::Color)
            }
            PropValue::Number(number) => number_px(number).map(StyleValue::Length),
            PropValue::Token(token) => index
                .resolve_color(&token.variable_id, modes)
                .map(StyleValue::Color)
                .or_else(|| {
                    index
                        .resolve_number(&token.variable_id, modes)
                        .map(StyleValue::Length)
                }),
            _ => None,
        };
        if let Some(resolved) = resolved {
            style.insert(spec.key, resolved);
        }
    }
    style
}

/// Variant choices that reproduce `wanted` with the definition's own
/// variants, one map of axis to option per fix, best first. Empty when no
/// axis can stand in for the wanted values.
pub fn match_variants(
    definition: &ComponentDefinition,
    wanted: &Style,
    classes: &dyn ClassResolver,
    index: &LibraryIndex<'_>,
    modes: &Modes,
) -> Vec<BTreeMap<String, String>> {
    let mut axes: Vec<(String, Vec<String>)> = Vec::new();
    for axis in &definition.variants {
        let options: Vec<(String, Style)> = axis
            .options
            .iter()
            .map(|option| {
                let infos: Vec<ClassInfo> = split_classes(&option.classes)
                    .into_iter()
                    .map(|class| classes.classify(class))
                    .collect();
                (
                    option.name.clone(),
                    style_from_classes(&infos, index, modes),
                )
            })
            .collect();
        let relevant: Vec<&'static str> = wanted
            .keys()
            .copied()
            .filter(|prop| options.iter().any(|(_, style)| style.contains_key(prop)))
            .collect();
        if relevant.is_empty() {
            continue;
        }
        let has_color = relevant
            .iter()
            .any(|prop| matches!(wanted.get(prop), Some(StyleValue::Color(_))));
        let mut scored: Vec<(f64, String)> = options
            .iter()
            .filter_map(|(name, style)| {
                score(wanted, style, &relevant).map(|score| (score, name.clone()))
            })
            .collect();
        scored.sort_by(|a, b| a.0.total_cmp(&b.0));
        let chosen: Vec<String> = if has_color {
            // Every option whose color fits is a real alternative.
            scored.into_iter().map(|(_, name)| name).collect()
        } else {
            let best = scored.first().map_or(0.0, |(score, _)| *score);
            scored
                .into_iter()
                .filter(|(score, _)| *score - best < 0.01)
                .map(|(_, name)| name)
                .collect()
        };
        if !chosen.is_empty() {
            axes.push((axis.name.clone(), chosen));
        }
    }
    if axes.is_empty() {
        return Vec::new();
    }
    let mut combinations: Vec<BTreeMap<String, String>> = vec![BTreeMap::new()];
    for (axis, options) in axes {
        let mut next = Vec::new();
        for combination in &combinations {
            for option in &options {
                let mut extended = combination.clone();
                extended.insert(axis.clone(), option.clone());
                next.push(extended);
            }
        }
        next.truncate(MAX_COMBINATIONS);
        combinations = next;
    }
    combinations
}

/// How far an option's style is from the wanted one on the relevant
/// properties, or `None` when a wanted color does not fit at all.
fn score(wanted: &Style, option: &Style, relevant: &[&'static str]) -> Option<f64> {
    let mut total = 0.0;
    for prop in relevant {
        let Some(want) = wanted.get(prop) else {
            continue;
        };
        match (want, option.get(prop)) {
            (StyleValue::Color(want), Some(StyleValue::Color(have))) => {
                if !want.same_family(have, SAME_HUE_DEGREES) {
                    return None;
                }
                total += want.hue_distance(have) / SAME_HUE_DEGREES + (want.l - have.l).abs();
            }
            (StyleValue::Color(_), _) => return None,
            (StyleValue::Length(want), Some(StyleValue::Length(have))) => {
                total += (want - have).abs() / 16.0;
            }
            (StyleValue::Length(want), None) => total += want.abs() / 16.0,
            (StyleValue::Length(_), Some(StyleValue::Color(_))) => total += 10.0,
        }
    }
    Some(total)
}

/// `variant="primary" size="lg"` in axis order.
pub fn variant_attrs(
    definition: &ComponentDefinition,
    choice: &BTreeMap<String, String>,
) -> String {
    definition
        .variants
        .iter()
        .filter_map(|axis| {
            choice
                .get(&axis.name)
                .map(|option| format!("{}=\"{option}\"", axis.name))
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// "primary variant at size lg" style wording for a fix description.
pub fn describe_choice(
    definition: &ComponentDefinition,
    choice: &BTreeMap<String, String>,
) -> String {
    definition
        .variants
        .iter()
        .filter_map(|axis| {
            choice
                .get(&axis.name)
                .map(|option| format!("{} {option}", axis.name))
        })
        .collect::<Vec<_>>()
        .join(", ")
}
