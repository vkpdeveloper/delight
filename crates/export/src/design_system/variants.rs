//! Every component's CVA variants in one TypeScript module, so app code can
//! style its own elements exactly like a library component.

use crate::names::pascal_case;
use delight_protocol::ComponentDefinition;
use std::collections::BTreeSet;
use std::fmt::Write as _;

/// Where the module goes.
pub const VARIANTS_PATH: &str = "src/delight/variants.ts";

fn js_string(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_owned())
}

fn is_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

fn key(name: &str) -> String {
    if is_identifier(name) {
        name.to_owned()
    } else {
        js_string(name)
    }
}

/// The exported name for a component's variants: `Button` gives
/// `buttonVariants`.
pub fn variants_name(component: &str) -> String {
    let pascal = pascal_case(component, "Component");
    let mut chars = pascal.chars();
    let first = chars.next().map(|c| c.to_ascii_lowercase()).unwrap_or('c');
    format!("{first}{}Variants", chars.as_str())
}

/// The module source and the notes on variants it could not express.
pub fn variants_module(
    components: &[&ComponentDefinition],
    project_name: &str,
) -> (Option<String>, Vec<String>) {
    let mut notes = Vec::new();
    let mut body = String::new();
    let mut used = BTreeSet::new();
    for def in components {
        if def.variants.is_empty() {
            continue;
        }
        let mut name = variants_name(&def.name);
        let mut n = 2;
        while !used.insert(name.clone()) {
            name = format!(
                "{}{n}Variants",
                variants_name(&def.name).trim_end_matches("Variants")
            );
            n += 1;
        }
        let type_name = format!("{}Props", {
            let mut chars = name.chars();
            let first = chars.next().map(|c| c.to_ascii_uppercase()).unwrap_or('C');
            format!("{first}{}", chars.as_str())
        });
        let _ = writeln!(body, "\n/** Variants of {} */", def.name.replace("*/", ""));
        let _ = writeln!(
            body,
            "export const {name} = cva({}, {{",
            js_string(def.base_classes.trim())
        );
        body.push_str("  variants: {\n");
        let mut defaults = Vec::new();
        for axis in &def.variants {
            let _ = writeln!(body, "    {}: {{", key(&axis.name));
            for option in &axis.options {
                let _ = writeln!(
                    body,
                    "      {}: {},",
                    key(&option.name),
                    js_string(option.classes.trim())
                );
            }
            body.push_str("    },\n");
            if axis.options.iter().any(|o| o.name == axis.default_option) {
                defaults.push((key(&axis.name), js_string(&axis.default_option)));
            } else {
                notes.push(format!(
                    "{} axis {} names default {}, which is not one of its options; it has no default in variants.ts.",
                    def.name, axis.name, axis.default_option
                ));
            }
        }
        body.push_str("  },\n");
        if !defaults.is_empty() {
            body.push_str("  defaultVariants: {\n");
            for (axis, option) in defaults {
                let _ = writeln!(body, "    {axis}: {option},");
            }
            body.push_str("  },\n");
        }
        body.push_str("});\n");
        let _ = writeln!(
            body,
            "export type {type_name} = VariantProps<typeof {name}>;"
        );
    }
    if body.is_empty() {
        return (None, notes);
    }
    let source = format!(
        "// CVA variants of the components in the Delight project {}.\n// Each class string is complete and static, so Tailwind finds it.\nimport {{ cva, type VariantProps }} from \"class-variance-authority\";\n{body}",
        js_string(project_name)
    );
    (Some(source), notes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(variants_name("Button"), "buttonVariants");
        assert_eq!(variants_name("CardHeader"), "cardHeaderVariants");
        assert_eq!(key("default"), "default");
        assert_eq!(key("icon-sm"), "\"icon-sm\"");
    }
}
