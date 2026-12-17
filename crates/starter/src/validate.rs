//! Checks a library against the contracts and the starter's own rules.
//!
//! These checks apply to any library, not only the starter: IDs are well
//! formed and unique, every variable has a value of its type for every mode
//! of its collection, aliases resolve without cycles, component properties,
//! variants, slots and override rules are consistent, and every class string
//! is static and names only color tokens the library defines.

use crate::color;
use crate::resolve::{ModeSelection, resolve};
use delight_protocol::{
    ComponentDefinition, ComponentPropType, Library, ScalarValue, Variable, VariableType,
    VariableValue,
};
use std::collections::BTreeSet;
use std::fmt;

/// One problem found in a library.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    /// Where the problem is, such as `components.Button.variants.size`.
    pub path: String,
    pub message: String,
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.path, self.message)
    }
}

#[derive(Default)]
struct Problems(Vec<Problem>);

impl Problems {
    fn add(&mut self, path: impl Into<String>, message: impl Into<String>) {
        self.0.push(Problem {
            path: path.into(),
            message: message.into(),
        });
    }
}

/// Every problem in `library`. An empty list means it is valid.
pub fn validate_library(library: &Library) -> Vec<Problem> {
    let mut problems = Problems::default();
    check_collections(library, &mut problems);
    check_variables(library, &mut problems);
    check_components(library, &mut problems);
    problems.0
}

fn check_collections(library: &Library, problems: &mut Problems) {
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    let mut mode_ids = BTreeSet::new();
    for collection in &library.collections {
        let path = format!("collections.{}", collection.name);
        if !collection.id.is_valid() {
            problems.add(&path, format!("invalid ID `{}`", collection.id));
        }
        if !ids.insert(&collection.id) {
            problems.add(&path, format!("duplicate ID `{}`", collection.id));
        }
        if !names.insert(&collection.name) {
            problems.add(&path, "duplicate collection name");
        }
        if collection.modes.is_empty() {
            problems.add(&path, "a collection needs at least one mode");
        }
        let mut mode_names = BTreeSet::new();
        for mode in &collection.modes {
            if !mode.id.is_valid() {
                problems.add(&path, format!("invalid mode ID `{}`", mode.id));
            }
            if !mode_ids.insert(&mode.id) {
                problems.add(&path, format!("duplicate mode ID `{}`", mode.id));
            }
            if !mode_names.insert(&mode.name) {
                problems.add(&path, format!("duplicate mode name `{}`", mode.name));
            }
        }
        if !collection
            .modes
            .iter()
            .any(|mode| mode.id == collection.default_mode_id)
        {
            problems.add(
                &path,
                "the default mode is not one of the collection's modes",
            );
        }
    }
}

fn check_variables(library: &Library, problems: &mut Problems) {
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    let mut css_names = BTreeSet::new();
    for variable in &library.variables {
        let path = format!("variables.{}", variable.name);
        if !variable.id.is_valid() {
            problems.add(&path, format!("invalid ID `{}`", variable.id));
        }
        if !ids.insert(&variable.id) {
            problems.add(&path, format!("duplicate ID `{}`", variable.id));
        }
        if !names.insert(&variable.name) {
            problems.add(&path, "duplicate variable name");
        }
        if !css_names.insert(&variable.css_name) {
            problems.add(&path, format!("duplicate CSS name `{}`", variable.css_name));
        }
        if !is_css_custom_property(&variable.css_name) {
            problems.add(
                &path,
                format!(
                    "CSS name `{}` is not a lowercase custom property",
                    variable.css_name
                ),
            );
        }
        let Some(collection) = library
            .collections
            .iter()
            .find(|collection| collection.id == variable.collection_id)
        else {
            problems.add(
                &path,
                format!("unknown collection `{}`", variable.collection_id),
            );
            continue;
        };
        let modes: BTreeSet<_> = collection.modes.iter().map(|mode| &mode.id).collect();
        let valued: BTreeSet<_> = variable.values.keys().collect();
        if modes != valued {
            problems.add(
                &path,
                format!("needs exactly one value per mode of `{}`", collection.name),
            );
        }
        for (mode, value) in &variable.values {
            check_variable_value(
                library,
                variable,
                value,
                &format!("{path}.{mode}"),
                problems,
            );
        }
        for mode in &collection.modes {
            let selection = ModeSelection::from([(collection.id.clone(), mode.id.clone())]);
            if let Err(error) = resolve(library, &variable.id, &selection) {
                problems.add(format!("{path}.{}", mode.name), error.to_string());
            }
        }
    }
}

fn check_variable_value(
    library: &Library,
    variable: &Variable,
    value: &VariableValue,
    path: &str,
    problems: &mut Problems,
) {
    let expected = variable.value_type;
    let matches = match value {
        VariableValue::Alias(target) => {
            match library
                .variables
                .iter()
                .find(|other| other.id == target.variable_id)
            {
                None => {
                    problems.add(path, format!("alias to unknown `{}`", target.variable_id));
                    return;
                }
                Some(other) if other.id == variable.id => {
                    problems.add(path, "a variable cannot alias itself");
                    return;
                }
                Some(other) => other.value_type == expected,
            }
        }
        VariableValue::Color(literal) => {
            if color::parse_color(&literal.value).is_none() {
                problems.add(
                    path,
                    format!("`{}` is not a supported color", literal.value),
                );
            }
            expected == VariableType::Color
        }
        VariableValue::Dimension(number) => {
            if !matches!(
                number.unit,
                delight_protocol::Unit::Px
                    | delight_protocol::Unit::Rem
                    | delight_protocol::Unit::Em
                    | delight_protocol::Unit::Percent
            ) {
                problems.add(path, "a dimension needs px, rem, em or percent");
            }
            expected == VariableType::Dimension
        }
        VariableValue::Number(_) => expected == VariableType::Number,
        VariableValue::String(_) => expected == VariableType::String,
        VariableValue::Boolean(_) => expected == VariableType::Boolean,
        VariableValue::FontFamily(family) => {
            if family.value.trim().is_empty() {
                problems.add(path, "a font family cannot be empty");
            }
            expected == VariableType::FontFamily
        }
        VariableValue::FontWeight(_) => expected == VariableType::FontWeight,
        VariableValue::Typography(_) => expected == VariableType::Typography,
        VariableValue::Shadow(shadows) => {
            for shadow in &shadows.value {
                if color::parse_color(&shadow.color).is_none() {
                    problems.add(
                        path,
                        format!("shadow color `{}` is not supported", shadow.color),
                    );
                }
            }
            expected == VariableType::Shadow
        }
    };
    if !matches {
        problems.add(path, format!("value does not match type {expected:?}"));
    }
}

fn is_css_custom_property(name: &str) -> bool {
    name.strip_prefix("--").is_some_and(|rest| {
        !rest.is_empty()
            && !rest.starts_with('-')
            && !rest.ends_with('-')
            && rest
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// CSS names of the library's color variables without the leading `--`,
/// which are the color names Tailwind utilities may use (`bg-primary`).
fn color_names(library: &Library) -> BTreeSet<String> {
    library
        .variables
        .iter()
        .filter(|variable| variable.value_type == VariableType::Color)
        .filter_map(|variable| variable.css_name.strip_prefix("--"))
        .map(str::to_owned)
        .collect()
}

fn check_components(library: &Library, problems: &mut Problems) {
    let colors = color_names(library);
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    for definition in &library.components {
        let path = format!("components.{}", definition.name);
        if !definition.id.is_valid() {
            problems.add(&path, format!("invalid ID `{}`", definition.id));
        }
        if !ids.insert(&definition.id) {
            problems.add(&path, format!("duplicate ID `{}`", definition.id));
        }
        if !names.insert(&definition.name) {
            problems.add(&path, "duplicate component name");
        }
        if !is_pascal_case(&definition.name) {
            problems.add(&path, "a component name must be PascalCase");
        }
        if definition.tsx.trim().is_empty() {
            problems.add(&path, "missing TSX source");
        }
        if definition.description.trim().is_empty() {
            problems.add(&path, "missing description");
        }
        if definition.source.registry_item.is_none() || definition.source.pinned_version.is_none() {
            problems.add(
                &path,
                "the source needs a registry item and a pinned version",
            );
        }
        if !definition.states.iter().any(|state| state == "rest") {
            problems.add(&path, "the states need at least `rest`");
        }
        check_properties(definition, &path, problems);
        check_variants(definition, &path, &colors, problems);
        check_slots(library, definition, &path, problems);
        check_classes(
            &definition.base_classes,
            &format!("{path}.baseClasses"),
            &colors,
            problems,
        );
        check_override_rules(definition, &path, problems);
    }
}

fn is_pascal_case(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_uppercase())
        && name.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn is_camel_case(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_lowercase())
        && name.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn check_properties(definition: &ComponentDefinition, path: &str, problems: &mut Problems) {
    let mut names = BTreeSet::new();
    for property in &definition.properties {
        let path = format!("{path}.properties.{}", property.name);
        if !is_camel_case(&property.name) {
            problems.add(&path, "a property name must be camelCase");
        }
        if !names.insert(&property.name) {
            problems.add(&path, "duplicate property");
        }
        if property.prop_type == ComponentPropType::Enum {
            if property.options.is_empty() {
                problems.add(&path, "an enum property needs options");
            }
            let unique: BTreeSet<_> = property.options.iter().collect();
            if unique.len() != property.options.len() {
                problems.add(&path, "duplicate enum option");
            }
        } else if !property.options.is_empty() {
            problems.add(&path, "only enum properties take options");
        }
        if let Some(default) = &property.default_value {
            let fits = match (property.prop_type, default) {
                (ComponentPropType::String, ScalarValue::String(_)) => true,
                (ComponentPropType::Number, ScalarValue::Number(_)) => true,
                (ComponentPropType::Boolean, ScalarValue::Bool(_)) => true,
                (ComponentPropType::Enum, ScalarValue::String(value)) => {
                    property.options.contains(value)
                }
                _ => false,
            };
            if !fits {
                problems.add(&path, "the default value does not fit the property type");
            }
        }
    }
}

fn check_variants(
    definition: &ComponentDefinition,
    path: &str,
    colors: &BTreeSet<String>,
    problems: &mut Problems,
) {
    let mut axes = BTreeSet::new();
    for axis in &definition.variants {
        let path = format!("{path}.variants.{}", axis.name);
        if !is_camel_case(&axis.name) {
            problems.add(&path, "a variant axis name must be camelCase");
        }
        if !axes.insert(&axis.name) {
            problems.add(&path, "duplicate variant axis");
        }
        if definition
            .properties
            .iter()
            .any(|property| property.name == axis.name)
        {
            problems.add(&path, "a variant axis and a property share a name");
        }
        if axis.options.is_empty() {
            problems.add(&path, "a variant axis needs options");
        }
        let mut options = BTreeSet::new();
        for option in &axis.options {
            if !options.insert(&option.name) {
                problems.add(&path, format!("duplicate option `{}`", option.name));
            }
            check_classes(
                &option.classes,
                &format!("{path}.{}", option.name),
                colors,
                problems,
            );
        }
        if !axis
            .options
            .iter()
            .any(|option| option.name == axis.default_option)
        {
            problems.add(
                &path,
                format!("default option `{}` is not an option", axis.default_option),
            );
        }
    }
}

fn check_slots(
    library: &Library,
    definition: &ComponentDefinition,
    path: &str,
    problems: &mut Problems,
) {
    let mut names = BTreeSet::new();
    for slot in &definition.slots {
        let path = format!("{path}.slots.{}", slot.name);
        if !is_camel_case(&slot.name) {
            problems.add(&path, "a slot name must be camelCase");
        }
        if !names.insert(&slot.name) {
            problems.add(&path, "duplicate slot");
        }
        for allowed in &slot.allowed_components {
            if !library
                .components
                .iter()
                .any(|component| &component.id == allowed)
            {
                problems.add(&path, format!("allows unknown component `{allowed}`"));
            }
        }
    }
}

fn check_override_rules(definition: &ComponentDefinition, path: &str, problems: &mut Problems) {
    let rules = &definition.override_rules;
    for key in rules.allowed.iter().chain(&rules.reserved) {
        if !key.is_valid() {
            problems.add(
                format!("{path}.overrideRules"),
                format!("unknown property `{}`", key.as_str()),
            );
        }
    }
    let reserved: BTreeSet<_> = rules.reserved.iter().collect();
    for key in &rules.allowed {
        if reserved.contains(key) {
            problems.add(
                format!("{path}.overrideRules"),
                format!("`{}` is both allowed and reserved", key.as_str()),
            );
        }
    }
}

fn check_classes(classes: &str, path: &str, colors: &BTreeSet<String>, problems: &mut Problems) {
    for message in class_problems(classes) {
        problems.add(path, message);
    }
    for message in color_reference_problems(classes, colors) {
        problems.add(path, message);
    }
}

/// Characters a static Tailwind class may contain, besides ASCII letters
/// and digits.
const CLASS_PUNCTUATION: &str = "-_:/.[]()&>*%#,=!@+~";

/// Problems that make a class string non-static: anything a build tool
/// could not detect by reading the string, such as interpolation, quotes,
/// unbalanced brackets or a half-written class. The `dark:` variant is also
/// refused, because color modes come from tokens, not from variants.
pub fn class_problems(classes: &str) -> Vec<String> {
    let mut problems = Vec::new();
    if classes.contains("${") || classes.contains('{') || classes.contains('}') {
        problems.push("contains interpolation".to_owned());
    }
    let mut seen = BTreeSet::new();
    for token in classes.split_whitespace() {
        if !seen.insert(token) {
            problems.push(format!("`{token}` appears twice"));
        }
        if let Some(bad) = token
            .chars()
            .find(|c| !c.is_ascii_alphanumeric() && !CLASS_PUNCTUATION.contains(*c))
        {
            problems.push(format!("`{token}` contains `{bad}`"));
            continue;
        }
        if !balanced(token) {
            problems.push(format!("`{token}` has unbalanced brackets"));
            continue;
        }
        if token.ends_with(['-', ':', '/']) {
            problems.push(format!("`{token}` is incomplete"));
            continue;
        }
        let (variants, utility) = split_variants(token);
        if utility.is_empty() || variants.iter().any(|variant| variant.is_empty()) {
            problems.push(format!("`{token}` is incomplete"));
        }
        if variants.contains(&"dark") {
            problems.push(format!(
                "`{token}` uses `dark:`; color modes come from tokens"
            ));
        }
    }
    problems
}

fn balanced(token: &str) -> bool {
    let mut stack = Vec::new();
    for c in token.chars() {
        match c {
            '[' | '(' => stack.push(c),
            ']' => {
                if stack.pop() != Some('[') {
                    return false;
                }
            }
            ')' => {
                if stack.pop() != Some('(') {
                    return false;
                }
            }
            _ => {}
        }
    }
    stack.is_empty()
}

/// Splits `md:hover:bg-primary/90` into its variants and the utility,
/// ignoring colons inside brackets.
fn split_variants(token: &str) -> (Vec<&str>, &str) {
    let mut depth = 0usize;
    let mut start = 0;
    let mut variants = Vec::new();
    for (index, c) in token.char_indices() {
        match c {
            '[' | '(' => depth += 1,
            ']' | ')' => depth = depth.saturating_sub(1),
            ':' if depth == 0 => {
                variants.push(&token[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    (variants, &token[start..])
}

const COLOR_PREFIXES: &[&str] = &["bg", "text", "border", "ring", "outline", "fill", "stroke"];

const TEXT_KEYWORDS: &[&str] = &[
    "xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl", "9xl", "left",
    "center", "right", "justify", "start", "end", "wrap", "nowrap", "balance", "pretty",
    "ellipsis", "clip",
];

const BG_KEYWORDS: &[&str] = &[
    "none",
    "fixed",
    "local",
    "scroll",
    "auto",
    "cover",
    "contain",
    "center",
    "top",
    "bottom",
    "left",
    "right",
    "repeat",
    "no-repeat",
    "clip-border",
    "clip-padding",
    "clip-content",
    "clip-text",
    "origin-border",
    "origin-padding",
    "origin-content",
];

const LINE_STYLES: &[&str] = &[
    "solid", "dashed", "dotted", "double", "hidden", "none", "collapse", "separate",
];

const BORDER_SIDES: &[&str] = &["x", "y", "t", "b", "l", "r", "s", "e"];

/// Problems where a color utility (`bg-`, `text-`, `border-`, `ring-`,
/// `outline-`, `fill-`, `stroke-`) names a color that is not one of
/// `colors`. Arbitrary values (`bg-[...]`) are left to the
/// `no-arbitrary-values` and `no-raw-colors` rules.
pub fn color_reference_problems(classes: &str, colors: &BTreeSet<String>) -> Vec<String> {
    let mut problems = Vec::new();
    for token in classes.split_whitespace() {
        let (_, utility) = split_variants(token);
        let utility = utility.trim_start_matches(['!', '-']);
        for prefix in COLOR_PREFIXES {
            let Some(rest) = utility
                .strip_prefix(*prefix)
                .and_then(|rest| rest.strip_prefix('-'))
            else {
                continue;
            };
            if !color_rest_ok(prefix, rest, colors) {
                problems.push(format!("`{token}` names no color token in this library"));
            }
            break;
        }
    }
    problems
}

fn is_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())
}

/// `primary/90` becomes `primary`.
fn strip_opacity(text: &str) -> &str {
    match text.rsplit_once('/') {
        Some((color, opacity)) if is_digits(opacity) || opacity.starts_with('[') => color,
        _ => text,
    }
}

fn is_color(text: &str, colors: &BTreeSet<String>) -> bool {
    let base = strip_opacity(text);
    colors.contains(base) || matches!(base, "transparent" | "current" | "inherit")
}

fn color_rest_ok(prefix: &str, rest: &str, colors: &BTreeSet<String>) -> bool {
    if rest.starts_with('[') || rest.starts_with('(') || is_color(rest, colors) {
        return true;
    }
    match prefix {
        "text" => TEXT_KEYWORDS.contains(&rest),
        "bg" => BG_KEYWORDS.contains(&rest),
        "border" => {
            is_digits(rest)
                || LINE_STYLES.contains(&rest)
                || BORDER_SIDES.iter().any(|side| {
                    rest == *side
                        || rest
                            .strip_prefix(*side)
                            .and_then(|tail| tail.strip_prefix('-'))
                            .is_some_and(|tail| {
                                is_digits(tail) || tail.starts_with('[') || is_color(tail, colors)
                            })
                })
        }
        "outline" => {
            is_digits(rest)
                || LINE_STYLES.contains(&rest)
                || rest
                    .strip_prefix("offset-")
                    .is_some_and(|tail| is_digits(tail) || tail.starts_with('['))
        }
        "ring" => {
            is_digits(rest)
                || rest == "inset"
                || rest.strip_prefix("offset-").is_some_and(|tail| {
                    is_digits(tail) || tail.starts_with('[') || is_color(tail, colors)
                })
        }
        "fill" | "stroke" => rest == "none" || is_digits(rest),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn colors() -> BTreeSet<String> {
        ["primary", "primary-foreground", "ring", "input", "black"]
            .into_iter()
            .map(str::to_owned)
            .collect()
    }

    #[test]
    fn accepts_static_shadcn_classes() {
        let classes = "inline-flex gap-2 focus-visible:ring-[3px] focus-visible:ring-ring/50 has-[>svg]:px-3 [&_svg]:size-4 [&:has([role=checkbox])]:pr-0 @container/card-header group-data-[size=sm]/switch:size-3 max-h-(--available-height)";
        assert_eq!(class_problems(classes), Vec::<String>::new());
    }

    #[test]
    fn refuses_dynamic_or_broken_classes() {
        assert!(!class_problems("bg-${color}").is_empty());
        assert!(!class_problems("bg-").is_empty());
        assert!(!class_problems("hover:").is_empty());
        assert!(!class_problems("w-[37px").is_empty());
        assert!(!class_problems("text-'red'").is_empty());
        assert!(!class_problems("dark:bg-primary").is_empty());
        assert!(!class_problems("px-2 px-2").is_empty());
    }

    #[test]
    fn checks_color_references() {
        let colors = colors();
        let fine = "bg-primary text-primary-foreground hover:bg-primary/90 border border-input border-b last:border-b-0 ring-0 ring-ring/50 outline-none text-sm text-left bg-transparent bg-black/50 fill-primary text-[13px] -translate-x-1/2";
        assert_eq!(
            color_reference_problems(fine, &colors),
            Vec::<String>::new()
        );
        assert_eq!(color_reference_problems("bg-primry", &colors).len(), 1);
        assert_eq!(color_reference_problems("text-blue-600", &colors).len(), 1);
        assert_eq!(color_reference_problems("border-t-red", &colors).len(), 1);
    }
}
