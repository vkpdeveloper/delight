#![allow(dead_code)]

//! A small project for the tests: a theme with a blue primary, and a
//! Button whose `lg` size is 48 px tall with 20 by 16 px padding.

use delight_lint::LintContext;
use delight_protocol::{ActorId, Artboard, ComponentDefinition, Library, Node, ProjectId};
use serde_json::{Value, json};

pub const NOW: &str = "2026-12-17T10:00:00Z";
pub const ARTBOARD: &str = "ab_page0001";
pub const SPECIMEN: &str = "ab_specimen01";
pub const BUTTON: &str = "cmp_button01";

pub fn variable(id: &str, css: &str, kind: &str, value: Value) -> Value {
    json!({
        "id": id,
        "collectionId": "col_color001",
        "name": css.trim_start_matches("--").replace('-', "."),
        "type": kind,
        "tier": "semantic",
        "values": { "mode_light001": value },
        "cssName": css,
        "description": "",
        "revision": 1
    })
}

pub fn color(id: &str, css: &str, value: &str) -> Value {
    variable(id, css, "color", json!({ "kind": "color", "value": value }))
}

pub fn dimension(id: &str, css: &str, px: f64) -> Value {
    variable(
        id,
        css,
        "dimension",
        json!({ "kind": "dimension", "value": px, "unit": "px" }),
    )
}

pub fn button(with_info: bool) -> Value {
    let mut variants = vec![
        json!({ "name": "primary", "classes": "bg-primary text-primary-foreground hover:bg-primary/90" }),
        json!({ "name": "secondary", "classes": "bg-secondary text-secondary-foreground hover:bg-secondary/80" }),
        json!({ "name": "destructive", "classes": "bg-destructive text-white hover:bg-destructive/90" }),
    ];
    if with_info {
        variants.push(json!({ "name": "info", "classes": "bg-info text-white hover:bg-info/90" }));
    }
    json!({
        "id": BUTTON,
        "name": "Button",
        "description": "A button.",
        "source": { "localRevision": 0 },
        "properties": [],
        "variants": [
            { "name": "variant", "options": variants, "defaultOption": "primary" },
            {
                "name": "size",
                "options": [
                    { "name": "sm", "classes": "h-8 gap-1.5 px-3" },
                    { "name": "md", "classes": "h-10 px-4 py-2" },
                    { "name": "lg", "classes": "h-12 px-5 py-4" }
                ],
                "defaultOption": "md"
            }
        ],
        "slots": [],
        "states": ["rest", "hover", "disabled"],
        "baseClasses": "inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium transition-all",
        "tsx": "export function Button() { return null }\n",
        "overrideRules": {
            "allowed": ["width", "widthMode", "md:widthMode"],
            "reserved": ["fill", "color", "radius", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"]
        },
        "specimenArtboardId": SPECIMEN,
        "protected": true,
        "revision": 3
    })
}

pub fn library_with(with_info: bool, components: Vec<Value>) -> Library {
    let mut variables = vec![
        color("var_primary1", "--primary", "#2563eb"),
        color("var_primfg01", "--primary-foreground", "#fafafa"),
        color("var_secondry1", "--secondary", "oklch(0.97 0 0)"),
        color("var_destruct1", "--destructive", "#dc2626"),
        dimension("var_space4001", "--space-4", 16.0),
        dimension("var_radius01", "--radius", 8.0),
    ];
    if with_info {
        variables.push(color("var_info0001", "--info", "#0284c7"));
    }
    let mut all = vec![button(with_info)];
    all.extend(components);
    serde_json::from_value(json!({
        "revision": 4,
        "collections": [{
            "id": "col_color001",
            "name": "Color",
            "modes": [{ "id": "mode_light001", "name": "Light" }],
            "defaultModeId": "mode_light001",
            "order": "a0"
        }],
        "variables": variables,
        "components": all,
        "assets": []
    }))
    .expect("test library")
}

pub fn library() -> Library {
    library_with(false, Vec::new())
}

pub fn artboard(id: &str, revision: u64) -> Artboard {
    serde_json::from_value(json!({
        "id": id,
        "pageId": "pg_page0001",
        "name": "Settings",
        "order": "a0",
        "x": 0, "y": 0, "width": 1280, "height": 800,
        "revision": revision,
        "modes": {},
        "locked": false
    }))
    .expect("test artboard")
}

pub fn context(library: &Library) -> LintContext<'_> {
    LintContext::new(
        ProjectId::parse("prj_project01").expect("project id"),
        library,
        ActorId::parse("act_linter001").expect("actor id"),
        NOW,
    )
}

pub fn node(value: Value) -> Node {
    let mut base = json!({
        "artboardId": ARTBOARD,
        "order": "a0",
        "kind": "frame",
        "name": "Frame",
        "visible": true,
        "locked": false,
        "props": {},
        "lastEditedRevision": 5
    });
    if let (Some(base), Some(extra)) = (base.as_object_mut(), value.as_object()) {
        for (key, value) in extra {
            base.insert(key.clone(), value.clone());
        }
    }
    serde_json::from_value(base).expect("test node")
}

pub fn fixture_button() -> ComponentDefinition {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../protocol/fixtures/component-button.json"
    ))
    .expect("fixture");
    serde_json::from_value(fixture["value"].clone()).expect("button fixture")
}
