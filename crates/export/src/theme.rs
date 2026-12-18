//! Project variables to CSS: custom properties per mode, the Tailwind theme
//! mapping for color tokens, and base styles.

use crate::classes::{css_number, css_shadows, font_stack};
use crate::names::{css_var_name, kebab_case};
use delight_protocol::{
    CollectionId, Library, ModeId, PropValue, Variable, VariableCollection, VariableId,
    VariableType, VariableValue,
};
use std::collections::BTreeMap;

/// A web font embedded in the export.
#[derive(Clone, Debug, PartialEq)]
pub struct FontFace {
    pub family: String,
    pub url: String,
    pub format: Option<&'static str>,
}

/// The CSS selector for a collection's non-default mode. A mode named Dark
/// also answers to `.dark`, as shadcn/ui expects.
pub fn mode_selector(collection: &VariableCollection, mode_name: &str) -> String {
    let attr = format!(
        "[data-{}=\"{}\"]",
        kebab_case(&collection.name),
        kebab_case(mode_name)
    );
    if mode_name.eq_ignore_ascii_case("dark") {
        format!(".dark, {attr}")
    } else {
        attr
    }
}

/// Attributes the exported root needs to select the chosen modes, and whether
/// one of them is a Dark mode (which also needs the `dark` class).
pub fn root_mode_attributes(
    library: &Library,
    chosen: &BTreeMap<CollectionId, ModeId>,
) -> (Vec<(String, String)>, bool) {
    let mut attrs = Vec::new();
    let mut dark = false;
    for collection in sorted_collections(library) {
        let Some(mode_id) = chosen.get(&collection.id) else {
            continue;
        };
        if *mode_id == collection.default_mode_id {
            continue;
        }
        let Some(mode) = collection.modes.iter().find(|m| m.id == *mode_id) else {
            continue;
        };
        attrs.push((
            format!("data-{}", kebab_case(&collection.name)),
            kebab_case(&mode.name),
        ));
        dark |= mode.name.eq_ignore_ascii_case("dark");
    }
    (attrs, dark)
}

fn sorted_collections(library: &Library) -> Vec<&VariableCollection> {
    let mut collections: Vec<&VariableCollection> = library.collections.iter().collect();
    collections.sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
    collections
}

fn find_variable<'a>(library: &'a Library, id: &VariableId) -> Option<&'a Variable> {
    library.variables.iter().find(|v| v.id == *id)
}

/// Follows aliases to a literal value, using the chosen mode for each
/// collection and its default mode otherwise.
pub fn resolve<'a>(
    library: &'a Library,
    id: &VariableId,
    chosen: &BTreeMap<CollectionId, ModeId>,
) -> Option<&'a VariableValue> {
    let mut current = id.clone();
    for _ in 0..32 {
        let var = find_variable(library, &current)?;
        let collection = library
            .collections
            .iter()
            .find(|c| c.id == var.collection_id)?;
        let mode = chosen
            .get(&collection.id)
            .filter(|m| var.values.contains_key(*m))
            .unwrap_or(&collection.default_mode_id);
        match var.values.get(mode)? {
            VariableValue::Alias(next) => current = next.variable_id.clone(),
            literal => return Some(literal),
        }
    }
    None
}

fn css_string(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

const TYPOGRAPHY_PARTS: [&str; 5] = [
    "font-family",
    "font-weight",
    "font-size",
    "line-height",
    "letter-spacing",
];

/// Custom property declarations for one variable in one mode.
fn declarations(
    library: &Library,
    var: &Variable,
    value: &VariableValue,
) -> Result<Vec<(String, String)>, String> {
    let name = css_var_name(&var.css_name);
    let one = |value: String| Ok(vec![(name.clone(), value)]);
    match value {
        VariableValue::Alias(target) => {
            let Some(target) = find_variable(library, &target.variable_id) else {
                return Err(format!(
                    "Token {} points at a missing token {}; it was left out of the theme.",
                    var.name,
                    target.variable_id.as_str()
                ));
            };
            let target_name = css_var_name(&target.css_name);
            if var.value_type == VariableType::Typography {
                Ok(TYPOGRAPHY_PARTS
                    .iter()
                    .map(|part| {
                        (
                            format!("{name}-{part}"),
                            format!("var(--{target_name}-{part})"),
                        )
                    })
                    .collect())
            } else {
                one(format!("var(--{target_name})"))
            }
        }
        VariableValue::Color(c) => one(c.value.trim().to_owned()),
        VariableValue::Dimension(n) | VariableValue::Number(n) | VariableValue::FontWeight(n) => {
            one(css_number(n))
        }
        VariableValue::String(s) => one(css_string(&s.value)),
        VariableValue::Boolean(b) => one(if b.value { "1" } else { "0" }.to_owned()),
        VariableValue::FontFamily(s) => one(font_stack(&s.value)),
        VariableValue::Shadow(s) => one(css_shadows(&s.value, library)),
        VariableValue::Typography(t) => {
            let parts = [
                &t.font_family,
                &t.font_weight,
                &t.font_size,
                &t.line_height,
                &t.letter_spacing,
            ];
            let mut out = Vec::new();
            for (part, value) in TYPOGRAPHY_PARTS.iter().zip(parts) {
                let css = match value {
                    PropValue::Token(t) => match find_variable(library, &t.variable_id) {
                        Some(target) => format!("var(--{})", css_var_name(&target.css_name)),
                        None => {
                            return Err(format!(
                                "Type style {} uses a missing token; it was left out of the theme.",
                                var.name
                            ));
                        }
                    },
                    PropValue::Number(n) => css_number(n),
                    PropValue::String(s) if *part == "font-family" => font_stack(&s.value),
                    PropValue::String(s) => s.value.clone(),
                    PropValue::Color(c) => c.value.clone(),
                    PropValue::Bool(b) => b.value.to_string(),
                    PropValue::Shadows(s) => css_shadows(&s.value, library),
                };
                out.push((format!("{name}-{part}"), css));
            }
            Ok(out)
        }
    }
}

/// The theme stylesheet and anything that could not be expressed in it.
pub fn theme_css(
    library: &Library,
    project_name: &str,
    fonts: &[FontFace],
) -> (String, Vec<String>) {
    let mut notes = Vec::new();
    let mut css = String::new();
    let title = project_name.replace("*/", "").replace('\n', " ");
    css.push_str(&format!(
        "/* Design tokens exported from the Delight project \"{title}\".\n   Import this file after tailwindcss in your main stylesheet. */\n\n"
    ));

    let collections = sorted_collections(library);
    let has_dark = collections
        .iter()
        .any(|c| c.modes.iter().any(|m| m.name.eq_ignore_ascii_case("dark")));
    if has_dark {
        css.push_str("@custom-variant dark (&:where(.dark, .dark *));\n\n");
    }

    for font in fonts {
        css.push_str("@font-face {\n");
        css.push_str(&format!("  font-family: {};\n", css_string(&font.family)));
        match font.format {
            Some(format) => css.push_str(&format!(
                "  src: url({}) format(\"{format}\");\n",
                css_string(&font.url)
            )),
            None => css.push_str(&format!("  src: url({});\n", css_string(&font.url))),
        }
        css.push_str("  font-display: swap;\n}\n\n");
    }

    // One block per mode: default modes on :root, the others on selectors.
    let mut blocks: Vec<(String, Vec<(String, String)>)> = vec![(":root".to_owned(), Vec::new())];
    let mut mode_blocks: BTreeMap<(usize, usize), Vec<(String, String)>> = BTreeMap::new();
    for var in &library.variables {
        let Some((ci, collection)) = collections
            .iter()
            .enumerate()
            .find(|(_, c)| c.id == var.collection_id)
        else {
            notes.push(format!(
                "Token {} belongs to a missing collection; it was left out of the theme.",
                var.name
            ));
            continue;
        };
        for (mi, mode) in collection.modes.iter().enumerate() {
            let Some(value) = var.values.get(&mode.id) else {
                continue;
            };
            match declarations(library, var, value) {
                Ok(decls) => {
                    if mode.id == collection.default_mode_id {
                        blocks[0].1.extend(decls);
                    } else {
                        mode_blocks.entry((ci, mi)).or_default().extend(decls);
                    }
                }
                Err(note) => {
                    if !notes.contains(&note) {
                        notes.push(note);
                    }
                }
            }
        }
    }
    for ((ci, mi), decls) in mode_blocks {
        let collection = collections[ci];
        blocks.push((mode_selector(collection, &collection.modes[mi].name), decls));
    }
    for (selector, decls) in &blocks {
        if decls.is_empty() {
            continue;
        }
        // Biome puts each selector of a list on its own line.
        css.push_str(&format!("{} {{\n", selector.replace(", ", ",\n")));
        for (name, value) in decls {
            css.push_str(&format!("  --{name}: {value};\n"));
        }
        css.push_str("}\n\n");
    }

    let colors: Vec<String> = library
        .variables
        .iter()
        .filter(|v| v.value_type == VariableType::Color)
        .map(|v| css_var_name(&v.css_name))
        .collect();
    if !colors.is_empty() {
        css.push_str("@theme inline {\n");
        let mut seen = std::collections::BTreeSet::new();
        for name in colors {
            if seen.insert(name.clone()) {
                css.push_str(&format!("  --color-{name}: var(--{name});\n"));
            }
        }
        css.push_str("}\n\n");
    }

    let has = |name: &str| {
        library
            .variables
            .iter()
            .any(|v| css_var_name(&v.css_name) == name)
    };
    let mut base = String::new();
    if has("border") {
        base.push_str("  *,\n  ::before,\n  ::after {\n    border-color: var(--border);\n  }\n");
    }
    if has("background") && has("foreground") {
        base.push_str(
            "  body {\n    background-color: var(--background);\n    color: var(--foreground);\n  }\n",
        );
    }
    if !base.is_empty() {
        css.push_str("@layer base {\n");
        css.push_str(&base);
        css.push_str("}\n");
    }
    (css, notes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::{ColorValue, Mode, TokenRef, VariableTier};

    #[test]
    fn modes_and_aliases() {
        let color = CollectionId::parse("col_t0000001").unwrap();
        let prim = CollectionId::parse("col_t0000002").unwrap();
        let light = ModeId::parse("mode_t0000001").unwrap();
        let dark = ModeId::parse("mode_t0000002").unwrap();
        let value = ModeId::parse("mode_t0000003").unwrap();
        let indigo = VariableId::parse("var_t0000001").unwrap();
        let white = VariableId::parse("var_t0000002").unwrap();
        let primary = VariableId::parse("var_t0000003").unwrap();
        let alias = |v: &VariableId| {
            VariableValue::Alias(TokenRef {
                variable_id: v.clone(),
            })
        };
        let lit = |c: &str| {
            VariableValue::Color(ColorValue {
                value: c.to_owned(),
            })
        };
        let var = |vid: &VariableId,
                   col: &CollectionId,
                   css: &str,
                   values: Vec<(ModeId, VariableValue)>| Variable {
            id: vid.clone(),
            collection_id: col.clone(),
            name: css.trim_start_matches('-').to_owned(),
            value_type: VariableType::Color,
            tier: VariableTier::Semantic,
            values: values.into_iter().collect(),
            css_name: css.to_owned(),
            description: String::new(),
            revision: 1,
        };
        let library = Library {
            revision: 1,
            collections: vec![
                VariableCollection {
                    id: color.clone(),
                    name: "Color".to_owned(),
                    modes: vec![
                        Mode {
                            id: light.clone(),
                            name: "Light".to_owned(),
                        },
                        Mode {
                            id: dark.clone(),
                            name: "Dark".to_owned(),
                        },
                    ],
                    default_mode_id: light.clone(),
                    order: "a0".to_owned(),
                },
                VariableCollection {
                    id: prim.clone(),
                    name: "Primitives".to_owned(),
                    modes: vec![Mode {
                        id: value.clone(),
                        name: "Value".to_owned(),
                    }],
                    default_mode_id: value.clone(),
                    order: "a1".to_owned(),
                },
            ],
            variables: vec![
                var(
                    &indigo,
                    &prim,
                    "--indigo-600",
                    vec![(value.clone(), lit("#4f46e5"))],
                ),
                var(
                    &white,
                    &prim,
                    "--white",
                    vec![(value.clone(), lit("#ffffff"))],
                ),
                var(
                    &primary,
                    &color,
                    "--primary",
                    vec![
                        (light.clone(), alias(&indigo)),
                        (dark.clone(), alias(&white)),
                    ],
                ),
            ],
            components: vec![],
            assets: vec![],
        };
        let (css, notes) = theme_css(&library, "Acme", &[]);
        assert!(notes.is_empty(), "{notes:?}");
        assert!(css.contains(":root {\n  --indigo-600: #4f46e5;\n"));
        assert!(css.contains("  --primary: var(--indigo-600);\n"));
        assert!(css.contains(".dark,\n[data-color=\"dark\"] {\n  --primary: var(--white);\n}"));
        assert!(css.contains("--color-primary: var(--primary);"));
        assert!(css.contains("@custom-variant dark"));

        let mut chosen = BTreeMap::new();
        assert_eq!(resolve(&library, &primary, &chosen), Some(&lit("#4f46e5")));
        chosen.insert(color.clone(), dark.clone());
        assert_eq!(resolve(&library, &primary, &chosen), Some(&lit("#ffffff")));
        let (attrs, is_dark) = root_mode_attributes(&library, &chosen);
        assert_eq!(attrs, vec![("data-color".to_owned(), "dark".to_owned())]);
        assert!(is_dark);
    }
}
