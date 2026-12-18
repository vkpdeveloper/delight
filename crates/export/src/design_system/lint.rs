//! Lint contracts: the project's rules, levels and allow lists, the tokens
//! and utilities code may use, and each component's public contract, plus an
//! ESLint config that runs the same `@shadcn/lint` rules Delight runs.

use super::css::ThemeMapping;
use super::variants::variants_name;
use crate::ComponentRef;
use crate::names::css_var_name;
use delight_protocol::{
    ComponentDefinition, ComponentPropType, Enforcement, Library, Policy, RULES, RuleLevel,
    ScalarValue, VariableTier, VariableType,
};
use serde_json::{Value, json};
use std::fmt::Write as _;

/// The contract file.
pub const CONTRACT_PATH: &str = "lint/delight-lint.json";
/// The ESLint config.
pub const ESLINT_PATH: &str = "lint/eslint.config.mjs";
/// The contract format name.
pub const CONTRACT_FORMAT: &str = "delight-lint-contract/1";

/// The lint toolchain Delight trusts, matching `crates/lint/toolchain`.
pub const LINT_TOOLCHAIN: &[(&str, &str)] = &[
    ("@shadcn/lint", "0.2.5"),
    ("@typescript-eslint/parser", "8.76.0"),
    ("eslint", "10.17.0"),
];

/// Rules `@shadcn/lint` checks in code. The rest are checked by Delight on
/// the canvas or in a rendered preview.
const CODE_RULES: &[&str] = &[
    "no-restyle",
    "no-raw-colors",
    "no-arbitrary-values",
    "no-inline-styles",
    "no-unknown-classes",
    "require-static-classes",
];

const RENDERED_RULES: &[&str] = &["overflow", "contrast", "accessible-name", "target-size"];

/// The level a rule has when the policy does not set it, as Delight's lint
/// applies it.
pub fn default_level(rule: &str) -> RuleLevel {
    match rule {
        "valid-structure" => RuleLevel::Blocking,
        "duplicate-control" | "detached-value" | "prefer-library-component" => {
            RuleLevel::Suggestion
        }
        _ => RuleLevel::Warning,
    }
}

fn level_name(level: RuleLevel) -> &'static str {
    match level {
        RuleLevel::Off => "off",
        RuleLevel::Suggestion => "suggestion",
        RuleLevel::Warning => "warning",
        RuleLevel::Blocking => "blocking",
    }
}

fn eslint_level(level: RuleLevel) -> &'static str {
    match level {
        RuleLevel::Off => "off",
        RuleLevel::Suggestion | RuleLevel::Warning => "warn",
        RuleLevel::Blocking => "error",
    }
}

fn enforcement_name(e: Enforcement) -> &'static str {
    match e {
        Enforcement::Explore => "explore",
        Enforcement::Guided => "guided",
        Enforcement::Strict => "strict",
    }
}

/// One rule as the contract states it.
#[derive(Clone, Debug, PartialEq)]
pub struct ContractRule {
    pub rule: String,
    pub level: RuleLevel,
    pub allow: Vec<String>,
}

/// Every Delight rule and every extra rule the policy names, with levels.
pub fn contract_rules(policy: &Policy) -> Vec<ContractRule> {
    let mut rules: Vec<ContractRule> = RULES
        .iter()
        .map(|rule| {
            let config = policy.rules.iter().find(|c| c.rule == *rule);
            ContractRule {
                rule: (*rule).to_owned(),
                level: config.map_or_else(|| default_level(rule), |c| c.level),
                allow: config.map(|c| c.allow.clone()).unwrap_or_default(),
            }
        })
        .collect();
    for config in &policy.rules {
        if !rules.iter().any(|r| r.rule == config.rule) {
            rules.push(ContractRule {
                rule: config.rule.clone(),
                level: config.level,
                allow: config.allow.clone(),
            });
        }
    }
    rules
}

fn checked_by(rule: &str) -> &'static str {
    if CODE_RULES.contains(&rule) || rule.starts_with("@shadcn/") {
        "@shadcn/lint"
    } else if RENDERED_RULES.contains(&rule) {
        "delight-render"
    } else {
        "delight"
    }
}

fn type_name(ty: VariableType) -> &'static str {
    match ty {
        VariableType::Color => "color",
        VariableType::Dimension => "dimension",
        VariableType::Number => "number",
        VariableType::String => "string",
        VariableType::Boolean => "boolean",
        VariableType::FontFamily => "fontFamily",
        VariableType::FontWeight => "fontWeight",
        VariableType::Typography => "typography",
        VariableType::Shadow => "shadow",
    }
}

fn tier_name(tier: VariableTier) -> &'static str {
    match tier {
        VariableTier::Primitive => "primitive",
        VariableTier::Semantic => "semantic",
        VariableTier::Component => "component",
    }
}

fn scalar(value: &ScalarValue) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

fn prop_type(ty: ComponentPropType) -> &'static str {
    match ty {
        ComponentPropType::String => "string",
        ComponentPropType::Number => "number",
        ComponentPropType::Boolean => "boolean",
        ComponentPropType::Enum => "enum",
    }
}

fn component_contract(def: &ComponentDefinition, reference: Option<&ComponentRef>) -> Value {
    let properties: Vec<Value> = def
        .properties
        .iter()
        .map(|p| {
            let mut v = json!({
                "name": p.name,
                "type": prop_type(p.prop_type),
                "required": p.required,
                "options": p.options,
            });
            if let Some(d) = &p.default_value {
                v["default"] = scalar(d);
            }
            v
        })
        .collect();
    let variants: serde_json::Map<String, Value> = def
        .variants
        .iter()
        .map(|axis| {
            (
                axis.name.clone(),
                json!({
                    "options": axis.options.iter().map(|o| o.name.clone()).collect::<Vec<_>>(),
                    "default": axis.default_option,
                }),
            )
        })
        .collect();
    let slots: Vec<Value> = def
        .slots
        .iter()
        .map(|s| {
            json!({
                "name": s.name,
                "required": s.required,
                "allowedComponents": s.allowed_components.iter().map(|c| c.as_str()).collect::<Vec<_>>(),
            })
        })
        .collect();
    let mut v = json!({
        "id": def.id.as_str(),
        "name": def.name,
        "properties": properties,
        "variants": variants,
        "slots": slots,
        "states": def.states,
        "overrides": {
            "allowed": def.override_rules.allowed.iter().map(|k| k.0.as_str()).collect::<Vec<_>>(),
            "reserved": def.override_rules.reserved.iter().map(|k| k.0.as_str()).collect::<Vec<_>>(),
        },
        "source": {
            "localRevision": def.source.local_revision,
        },
        "revision": def.revision,
    });
    if let Some(r) = &def.source.registry_item {
        v["source"]["registryItem"] = json!(r);
    }
    if let Some(f) = &def.source.foundation {
        v["source"]["foundation"] = json!(f);
    }
    if let Some(p) = &def.source.pinned_version {
        v["source"]["pinnedVersion"] = json!(p);
    }
    if let Some(reference) = reference {
        v["import"] = json!(reference.import_path);
        if let Some(file) = &reference.file {
            v["file"] = json!(file);
        }
    }
    if !def.variants.is_empty() {
        v["cva"] = json!({
            "module": "@/delight/variants",
            "export": variants_name(&def.name),
        });
    }
    v
}

/// The contract file's JSON.
pub fn contract_json(
    library: &Library,
    project_name: &str,
    policy: &Policy,
    policy_given: bool,
    mappings: &[ThemeMapping],
    refs: &[ComponentRef],
) -> Value {
    let rules: Vec<Value> = contract_rules(policy)
        .iter()
        .map(|r| {
            json!({
                "rule": r.rule,
                "level": level_name(r.level),
                "allow": r.allow,
                "checkedBy": checked_by(&r.rule),
            })
        })
        .collect();
    let tokens: Vec<Value> = library
        .variables
        .iter()
        .map(|var| {
            let css = format!("--{}", css_var_name(&var.css_name));
            let mut v = json!({
                "name": var.name,
                "cssName": css,
                "type": type_name(var.value_type),
                "tier": tier_name(var.tier),
            });
            if let Some(m) = mappings.iter().find(|m| m.css_name == css) {
                v["themeVariables"] =
                    json!(m.entries.iter().map(|(n, _)| n.clone()).collect::<Vec<_>>());
                v["utilities"] = json!(m.utilities);
            }
            v
        })
        .collect();
    let components: Vec<Value> = library
        .components
        .iter()
        .map(|def| component_contract(def, refs.iter().find(|r| r.component_id == def.id)))
        .collect();
    json!({
        "format": CONTRACT_FORMAT,
        "project": project_name,
        "policySource": if policy_given { "project" } else { "defaults" },
        "enforcement": enforcement_name(policy.enforcement),
        "rules": rules,
        "tokens": tokens,
        "components": components,
        "toolchain": LINT_TOOLCHAIN.iter().map(|(n, v)| format!("{n}@{v}")).collect::<Vec<_>>(),
    })
}

/// The ESLint flat config running `@shadcn/lint` at the policy's levels.
pub fn eslint_config(policy: &Policy) -> String {
    let mut rules = String::new();
    for rule in contract_rules(policy)
        .iter()
        .filter(|r| CODE_RULES.contains(&r.rule.as_str()))
    {
        let level = eslint_level(rule.level);
        let setting = if rule.rule == "no-restyle" && level != "off" {
            format!("[\"{level}\", {{ allow: [\"layout\"] }}]")
        } else {
            format!("\"{level}\"")
        };
        let _ = writeln!(rules, "      \"shadcn/{}\": {setting},", rule.rule);
    }
    format!(
        r#"// The Delight project's lint contract for code, run by @shadcn/lint.
// Add it to your own config:
//   import delight from "./lint/eslint.config.mjs";
//   export default [...delight, ...yourConfig];
// Levels come from the project policy; allow lists are in delight-lint.json.
import {{ plugin as shadcn }} from "@shadcn/lint";
import tsParser from "@typescript-eslint/parser";

export default [
  {{
    files: ["src/**/*.tsx", "src/**/*.ts"],
    languageOptions: {{
      parser: tsParser,
      parserOptions: {{ ecmaFeatures: {{ jsx: true }} }},
    }},
    plugins: {{ shadcn }},
    rules: {{
{rules}    }},
  }},
  {{
    // Component sources own their styling; restyling is checked where
    // they are used.
    files: ["src/components/ui/**"],
    rules: {{ "shadcn/no-restyle": "off" }},
  }},
];
"#
    )
}
