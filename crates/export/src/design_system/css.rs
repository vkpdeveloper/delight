//! The project's tokens as CSS: custom properties per collection and mode,
//! and the Tailwind v4 theme mapping that turns them into utilities.

use crate::classes::{css_number, css_shadows, font_stack};
use crate::names::{css_var_name, kebab_case};
use crate::theme::mode_selector;
use delight_protocol::{
    Library, Mode, PropValue, Variable, VariableCollection, VariableType, VariableValue,
};
use std::collections::BTreeSet;
use std::fmt::Write as _;

/// Collections in library order.
pub fn sorted_collections(library: &Library) -> Vec<&VariableCollection> {
    let mut collections: Vec<&VariableCollection> = library.collections.iter().collect();
    collections.sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
    collections
}

/// The default mode of a collection, or its first mode.
pub fn default_mode(collection: &VariableCollection) -> Option<&Mode> {
    collection
        .modes
        .iter()
        .find(|m| m.id == collection.default_mode_id)
        .or_else(|| collection.modes.first())
}

/// The selector a mode's block uses. A default mode sits on `:root`, and
/// also answers to its own data attribute when the collection has several
/// modes, so a subtree can switch back to it. Other modes use
/// [`mode_selector`], so a Dark mode also answers to `.dark`.
pub fn block_selector(collection: &VariableCollection, mode: &Mode) -> String {
    let is_default = default_mode(collection).is_some_and(|d| d.id == mode.id);
    if !is_default {
        return mode_selector(collection, &mode.name);
    }
    if collection.modes.len() > 1 {
        format!(
            ":root, [data-{}=\"{}\"]",
            kebab_case(&collection.name),
            kebab_case(&mode.name)
        )
    } else {
        ":root".to_owned()
    }
}

fn find_variable<'a>(
    library: &'a Library,
    id: &delight_protocol::VariableId,
) -> Option<&'a Variable> {
    library.variables.iter().find(|v| v.id == *id)
}

fn css_string(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The custom properties a typography token writes, after its own name.
pub const TYPOGRAPHY_PARTS: [&str; 5] = [
    "font-family",
    "font-weight",
    "font-size",
    "line-height",
    "letter-spacing",
];

/// Custom property declarations for one variable in one mode.
pub fn declarations(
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
                    "Token {} points at a missing token {}; it was left out of the CSS.",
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
                                "Type style {} uses a missing token; it was left out of the CSS.",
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

fn comment_text(text: &str) -> String {
    text.replace("*/", "").replace('\n', " ")
}

/// `tokens.css`: one block per collection and mode, every token's value in
/// that mode. Returns the stylesheet and the tokens it could not write.
pub fn tokens_css(library: &Library, project_name: &str) -> (String, Vec<String>) {
    let mut notes = Vec::new();
    let mut css = format!(
        "/* Design tokens exported from the Delight project \"{}\".\n   One block per collection and mode. Default modes sit on :root; select\n   another mode with its data attribute on any element (or .dark for Dark). */\n",
        comment_text(project_name)
    );
    for collection in sorted_collections(library) {
        let vars: Vec<&Variable> = library
            .variables
            .iter()
            .filter(|v| v.collection_id == collection.id)
            .collect();
        if vars.is_empty() {
            continue;
        }
        for mode in &collection.modes {
            let mut decls = Vec::new();
            for var in &vars {
                let Some(value) = var.values.get(&mode.id) else {
                    let note = format!(
                        "Token {} has no value in {} mode {}; that mode falls back to the default.",
                        var.name, collection.name, mode.name
                    );
                    if !notes.contains(&note) {
                        notes.push(note);
                    }
                    continue;
                };
                match declarations(library, var, value) {
                    Ok(list) => decls.extend(list),
                    Err(note) => {
                        if !notes.contains(&note) {
                            notes.push(note);
                        }
                    }
                }
            }
            if decls.is_empty() {
                continue;
            }
            let is_default = default_mode(collection).is_some_and(|d| d.id == mode.id);
            let _ = writeln!(
                css,
                "\n/* {} \u{b7} {}{} */",
                comment_text(&collection.name),
                comment_text(&mode.name),
                if is_default { " (default)" } else { "" }
            );
            let _ = writeln!(
                css,
                "{} {{",
                block_selector(collection, mode).replace(", ", ",\n")
            );
            for (name, value) in decls {
                let _ = writeln!(css, "  --{name}: {value};");
            }
            css.push_str("}\n");
        }
    }
    let collection_ids: BTreeSet<_> = library.collections.iter().map(|c| &c.id).collect();
    for var in &library.variables {
        if !collection_ids.contains(&var.collection_id) {
            notes.push(format!(
                "Token {} belongs to a missing collection; it was left out of the CSS.",
                var.name
            ));
        }
    }
    (css, notes)
}

/// One token's place in the Tailwind theme.
#[derive(Clone, Debug, PartialEq)]
pub struct ThemeMapping {
    pub variable: String,
    pub css_name: String,
    /// `@theme inline` entries: theme variable and value.
    pub entries: Vec<(String, String)>,
    /// Utility classes the mapping makes available, as examples.
    pub utilities: Vec<String>,
    /// What the utilities do not carry over.
    pub lossy: Vec<String>,
}

/// Why a token has no place in the Tailwind theme. It still works as a CSS
/// variable; `lossy` is set when something the token means is lost.
#[derive(Clone, Debug, PartialEq)]
pub struct NoMapping {
    pub note: String,
    pub lossy: bool,
}

fn info(note: String) -> NoMapping {
    NoMapping { note, lossy: false }
}

fn strip_any<'a>(name: &'a str, prefixes: &[&str]) -> Option<&'a str> {
    prefixes
        .iter()
        .find_map(|p| name.strip_prefix(p))
        .filter(|rest| !rest.is_empty())
}

fn named(ns: &str, rest: &str, css: &str) -> (String, String) {
    (format!("--{ns}-{rest}"), format!("var(--{css})"))
}

/// The Tailwind theme mapping for a token, or why it has none.
pub fn theme_mapping(var: &Variable) -> Result<ThemeMapping, NoMapping> {
    let css = css_var_name(&var.css_name);
    let mapping = |entries: Vec<(String, String)>, utilities: Vec<String>| {
        Ok(ThemeMapping {
            variable: var.name.clone(),
            css_name: format!("--{css}"),
            entries,
            utilities,
            lossy: Vec::new(),
        })
    };
    match var.value_type {
        VariableType::Color => {
            let rest = css
                .strip_prefix("color-")
                .filter(|r| !r.is_empty())
                .unwrap_or(&css);
            let utilities = ["bg", "text", "border", "ring", "outline", "fill", "stroke"]
                .iter()
                .map(|u| format!("{u}-{rest}"))
                .collect();
            mapping(vec![named("color", rest, &css)], utilities)
        }
        VariableType::FontFamily => {
            let rest = strip_any(&css, &["font-family-", "font-"]).unwrap_or(&css);
            mapping(
                vec![named("font", rest, &css)],
                vec![format!("font-{rest}")],
            )
        }
        VariableType::FontWeight => {
            let rest = strip_any(&css, &["font-weight-", "weight-"]).unwrap_or(&css);
            mapping(
                vec![named("font-weight", rest, &css)],
                vec![format!("font-{rest}")],
            )
        }
        VariableType::Shadow => {
            if let Some(rest) = strip_any(&css, &["inset-shadow-"]) {
                return mapping(
                    vec![named("inset-shadow", rest, &css)],
                    vec![format!("inset-shadow-{rest}")],
                );
            }
            if let Some(rest) = strip_any(&css, &["drop-shadow-"]) {
                return mapping(
                    vec![named("drop-shadow", rest, &css)],
                    vec![format!("drop-shadow-{rest}")],
                );
            }
            let rest = strip_any(&css, &["shadow-", "elevation-"]).unwrap_or(&css);
            mapping(
                vec![named("shadow", rest, &css)],
                vec![format!("shadow-{rest}")],
            )
        }
        VariableType::Typography => {
            let rest = strip_any(&css, &["text-", "typography-", "type-"]).unwrap_or(&css);
            let part = |p: &str| format!("var(--{css}-{p})");
            let mut result = mapping(
                vec![
                    (format!("--text-{rest}"), part("font-size")),
                    (format!("--text-{rest}--line-height"), part("line-height")),
                    (
                        format!("--text-{rest}--letter-spacing"),
                        part("letter-spacing"),
                    ),
                    (format!("--text-{rest}--font-weight"), part("font-weight")),
                ],
                vec![format!("text-{rest}")],
            );
            if let Ok(m) = &mut result {
                m.lossy.push(format!(
                    "Type style {} becomes text-{rest}, which sets size, line height, letter spacing and weight but not the font family; pair it with the family's font utility or var(--{css}-font-family).",
                    var.name
                ));
            }
            result
        }
        VariableType::Dimension | VariableType::Number => {
            dimension_mapping(var, &css).map(|(entries, utilities)| ThemeMapping {
                variable: var.name.clone(),
                css_name: format!("--{css}"),
                entries,
                utilities,
                lossy: Vec::new(),
            })
        }
        VariableType::String | VariableType::Boolean => Err(info(format!(
            "Token {} is a {}; Tailwind has no theme namespace for it, so use var(--{css}).",
            var.name,
            if var.value_type == VariableType::String {
                "string"
            } else {
                "boolean"
            }
        ))),
    }
}

type Entries = (Vec<(String, String)>, Vec<String>);

fn dimension_mapping(var: &Variable, css: &str) -> Result<Entries, NoMapping> {
    if css == "radius" {
        // shadcn/ui's radius scale, derived from one base radius.
        let entries = vec![
            (
                "--radius-sm".to_owned(),
                "calc(var(--radius) - 4px)".to_owned(),
            ),
            (
                "--radius-md".to_owned(),
                "calc(var(--radius) - 2px)".to_owned(),
            ),
            ("--radius-lg".to_owned(), "var(--radius)".to_owned()),
            (
                "--radius-xl".to_owned(),
                "calc(var(--radius) + 4px)".to_owned(),
            ),
        ];
        let utilities = ["rounded-sm", "rounded-md", "rounded-lg", "rounded-xl"]
            .iter()
            .map(|s| (*s).to_owned())
            .collect();
        return Ok((entries, utilities));
    }
    if css == "spacing" {
        // Tailwind's spacing scale is a multiple of --spacing.
        return Ok((
            vec![("--spacing".to_owned(), "var(--spacing)".to_owned())],
            ["p-4", "m-2", "gap-6", "w-10"]
                .iter()
                .map(|s| (*s).to_owned())
                .collect(),
        ));
    }
    let rules: &[(&[&str], &str, &[&str])] = &[
        (&["radius-", "rounded-"], "radius", &["rounded"]),
        (&["spacing-", "space-"], "spacing", &["p", "m", "gap"]),
        (&["font-size-", "text-"], "text", &["text"]),
        (&["letter-spacing-", "tracking-"], "tracking", &["tracking"]),
        (&["line-height-", "leading-"], "leading", &["leading"]),
        (&["container-"], "container", &["max-w"]),
        (&["blur-"], "blur", &["blur"]),
    ];
    for (prefixes, ns, utilities) in rules {
        if let Some(rest) = strip_any(css, prefixes) {
            return Ok((
                vec![named(ns, rest, css)],
                utilities.iter().map(|u| format!("{u}-{rest}")).collect(),
            ));
        }
    }
    if css.starts_with("breakpoint-") {
        return Err(NoMapping {
            note: format!(
                "Token {} looks like a breakpoint, but media queries cannot read CSS variables, so it is not a Tailwind breakpoint; set --breakpoint-* in your theme by hand.",
                var.name
            ),
            lossy: true,
        });
    }
    if css.contains("radius") {
        return Ok((
            vec![named("radius", css, css)],
            vec![format!("rounded-{css}")],
        ));
    }
    Err(info(format!(
        "Token {} has no Tailwind theme namespace; use it as var(--{css}).",
        var.name
    )))
}

/// `tailwind.css`: the dark variant, the `@theme inline` mapping and base
/// styles. Returns the stylesheet, every mapping, and the tokens that only
/// exist as CSS variables.
pub fn tailwind_css(library: &Library) -> (String, Vec<ThemeMapping>, Vec<NoMapping>) {
    let mut css = String::from(
        "/* Tailwind CSS v4 theme mapping for the tokens in tokens.css.\n   Every entry points at the token's custom property, so modes switch\n   utilities too. Import tokens.css unlayered so its values win. */\n",
    );
    let collections = sorted_collections(library);
    let mut dark_selectors = Vec::new();
    for collection in &collections {
        for mode in &collection.modes {
            if mode.name.eq_ignore_ascii_case("dark") {
                let attr = format!(
                    "[data-{}=\"{}\"]",
                    kebab_case(&collection.name),
                    kebab_case(&mode.name)
                );
                if !dark_selectors.contains(&attr) {
                    dark_selectors.push(attr);
                }
            }
        }
    }
    if !dark_selectors.is_empty() {
        let mut parts = vec![".dark".to_owned(), ".dark *".to_owned()];
        for attr in &dark_selectors {
            parts.push(attr.clone());
            parts.push(format!("{attr} *"));
        }
        let _ = writeln!(
            css,
            "\n@custom-variant dark (&:where({}));",
            parts.join(", ")
        );
    }

    let mut mappings = Vec::new();
    let mut css_only = Vec::new();
    let mut seen_entries = BTreeSet::new();
    let mut seen_vars = BTreeSet::new();
    let ordered: Vec<&Variable> = collections
        .iter()
        .flat_map(|c| {
            library
                .variables
                .iter()
                .filter(move |v| v.collection_id == c.id)
        })
        .collect();
    for var in ordered {
        if !seen_vars.insert(css_var_name(&var.css_name)) {
            continue;
        }
        match theme_mapping(var) {
            Ok(mut mapping) => {
                mapping
                    .entries
                    .retain(|(name, _)| seen_entries.insert(name.clone()));
                if !mapping.entries.is_empty() {
                    mappings.push(mapping);
                }
            }
            Err(note) => css_only.push(note),
        }
    }
    if !mappings.is_empty() {
        css.push_str("\n@theme inline {\n");
        for mapping in &mappings {
            for (name, value) in &mapping.entries {
                let _ = writeln!(css, "  {name}: {value};");
            }
        }
        css.push_str("}\n");
    }

    let has = |name: &str, ty: VariableType| {
        library
            .variables
            .iter()
            .any(|v| css_var_name(&v.css_name) == name && v.value_type == ty)
    };
    let mut base = String::new();
    if has("border", VariableType::Color) {
        base.push_str("  *,\n  ::before,\n  ::after {\n    border-color: var(--border);\n  }\n");
    }
    if has("background", VariableType::Color) && has("foreground", VariableType::Color) {
        base.push_str(
            "  body {\n    background-color: var(--background);\n    color: var(--foreground);\n  }\n",
        );
    }
    if !base.is_empty() {
        css.push_str("\n@layer base {\n");
        css.push_str(&base);
        css.push_str("}\n");
    }
    (css, mappings, css_only)
}

/// `theme.css`: the one file an app imports after `tailwindcss`.
pub fn theme_css(project_name: &str) -> String {
    format!(
        "/* The design system of the Delight project \"{}\".\n   Import after tailwindcss: @import \"tailwindcss\"; @import \"./delight/theme.css\"; */\n@import \"./tokens.css\";\n@import \"./tailwind.css\";\n",
        comment_text(project_name)
    )
}
