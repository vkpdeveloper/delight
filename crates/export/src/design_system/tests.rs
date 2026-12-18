//! Acceptance tests for the design system export, on a project seeded with
//! the starter library (shadcn/ui tokens with Light and Dark color modes,
//! Comfortable and Compact density, and the starter components).

use super::*;
use crate::{ExistingCodebase, ExistingComponent, export_snapshot};
use delight_protocol::{
    BoolValue, ColorValue, NumberValue, Project, ProjectId, RuleConfig, RuleLevel, StringValue,
    Typography, Unit, Variable, VariableId, VariableTier, VariableType,
};
use serde_json::{Value, json};

fn seeded() -> ExportSnapshot {
    let project: Project = serde_json::from_value(json!({
        "id": "prj_seededatom",
        "name": "Atom",
        "formatVersion": 1,
        "generation": 3,
        "documentRevision": 12,
        "libraryRevision": 1,
        "createdAt": "2026-12-18T00:00:00Z",
        "updatedAt": "2026-12-18T00:00:00Z"
    }))
    .expect("project parses");
    ExportSnapshot {
        project,
        pages: Vec::new(),
        artboards: Vec::new(),
        nodes: Vec::new(),
        library: delight_starter::library(),
        issues: Vec::new(),
        checkpoint: None,
        checks: None,
        asset_text: BTreeMap::new(),
    }
}

fn input(snapshot: &ExportSnapshot) -> ExportInput {
    ExportInput {
        project_id: snapshot.project.id.clone(),
        kind: ExportKind::DesignSystem,
        checkpoint_id: None,
        artboard_id: None,
        node_id: None,
        widths: Vec::new(),
        modes: Vec::new(),
    }
}

fn run(snapshot: &ExportSnapshot) -> Export {
    export_snapshot(snapshot, &input(snapshot), &ExportOptions::default())
        .expect("design system exports")
}

fn file<'a>(export: &'a Export, path: &str) -> &'a str {
    export
        .output
        .files
        .iter()
        .find(|f| f.path == path)
        .unwrap_or_else(|| {
            let paths: Vec<&str> = export
                .output
                .files
                .iter()
                .map(|f| f.path.as_str())
                .collect();
            panic!("{path} is missing; files: {paths:?}")
        })
        .contents
        .as_deref()
        .expect("text file")
}

fn json_file(export: &Export, path: &str) -> Value {
    serde_json::from_str(file(export, path)).expect("valid JSON")
}

/// The declarations of the block that follows `comment` in a stylesheet,
/// with its selector.
fn block<'a>(css: &'a str, comment: &str) -> (&'a str, &'a str) {
    let start = css
        .find(comment)
        .unwrap_or_else(|| panic!("no {comment} block in:\n{css}"));
    let rest = &css[start + comment.len()..];
    let open = rest.find('{').expect("block opens");
    let close = rest.find('}').expect("block closes");
    (rest[..open].trim(), &rest[open + 1..close])
}

#[test]
fn seeded_project_has_primary_in_light_and_dark_blocks() {
    let export = run(&seeded());
    let css = file(&export, TOKENS_CSS_PATH);

    let (selector, light) = block(css, "/* Color \u{b7} Light (default) */");
    assert_eq!(selector, ":root,\n[data-color=\"light\"]");
    assert!(
        light.contains("  --primary: var(--neutral-900);"),
        "{light}"
    );
    assert!(light.contains("  --primary-foreground: var(--neutral-50);"));

    let (selector, dark) = block(css, "/* Color \u{b7} Dark */");
    assert_eq!(selector, ".dark,\n[data-color=\"dark\"]");
    assert!(dark.contains("  --primary: var(--neutral-200);"), "{dark}");
    assert!(dark.contains("  --border: oklch(1 0 0 / 10%);"));

    let (selector, compact) = block(css, "/* Density \u{b7} Compact */");
    assert_eq!(selector, "[data-density=\"compact\"]");
    assert!(compact.contains("--spacing: 0.2rem;"), "{compact}");
    assert!(compact.contains("--radius: 0.5rem;"));

    let (selector, primitives) = block(css, "/* Primitives \u{b7} Value (default) */");
    assert_eq!(selector, ":root");
    assert!(primitives.contains("--neutral-900: oklch(0.205 0 0);"));
    assert!(primitives.contains("--font-sans: ui-sans-serif, system-ui, sans-serif;"));
    assert!(primitives.contains("--shadow-xs: 0px 1px 2px 0px #0000000d;"));

    // Light comes before Dark, so the Dark block wins where both match.
    assert!(css.find("Color \u{b7} Light").unwrap() < css.find("Color \u{b7} Dark").unwrap());
    assert!(
        export
            .output
            .manifest
            .unverified
            .iter()
            .all(|n| !n.contains("primary"))
    );
}

#[test]
fn design_system_tailwind_theme_maps_every_token_kind() {
    let export = run(&seeded());
    let css = file(&export, TAILWIND_CSS_PATH);
    for line in [
        "@custom-variant dark (&:where(.dark, .dark *, [data-color=\"dark\"], [data-color=\"dark\"] *));",
        "  --color-primary: var(--primary);",
        "  --color-primary-foreground: var(--primary-foreground);",
        "  --color-neutral-900: var(--neutral-900);",
        "  --font-sans: var(--font-sans);",
        "  --shadow-sm: var(--shadow-sm);",
        "  --spacing: var(--spacing);",
        "  --radius-md: calc(var(--radius) - 2px);",
        "  --radius-lg: var(--radius);",
        "    border-color: var(--border);",
        "    background-color: var(--background);",
    ] {
        assert!(css.contains(line), "missing {line:?} in:\n{css}");
    }
    let theme = file(&export, crate::THEME_PATH);
    assert!(theme.contains("@import \"./tokens.css\";\n@import \"./tailwind.css\";"));
    assert_eq!(export.report.entry, crate::THEME_PATH);
}

#[test]
fn design_system_writes_component_sources_and_cva_variants() {
    let export = run(&seeded());
    let paths: Vec<&str> = export
        .output
        .files
        .iter()
        .map(|f| f.path.as_str())
        .collect();
    for path in [
        "src/components/ui/button.tsx",
        "src/components/ui/card.tsx",
        "src/components/ui/table.tsx",
        "src/lib/utils.ts",
        variants::VARIANTS_PATH,
        lint::CONTRACT_PATH,
        lint::ESLINT_PATH,
        dtcg::MAIN_FILE,
        "tokens/color.dark.tokens.json",
        "tokens/density.compact.tokens.json",
        crate::REPORT_PATH,
    ] {
        assert!(paths.contains(&path), "{path} missing from {paths:?}");
    }
    assert_eq!(
        file(&export, "src/components/ui/button.tsx"),
        delight_starter::component("Button").unwrap().tsx
    );

    let ts = file(&export, variants::VARIANTS_PATH);
    assert!(ts.contains("import { cva, type VariantProps } from \"class-variance-authority\";"));
    assert!(ts.contains("export const buttonVariants = cva("), "{ts}");
    assert!(ts.contains(
        "      default: \"bg-primary text-primary-foreground shadow-xs hover:bg-primary/90\","
    ));
    assert!(
        ts.contains(
            "  defaultVariants: {\n    variant: \"default\",\n    size: \"default\",\n  },"
        )
    );
    assert!(ts.contains("export type ButtonVariantsProps = VariantProps<typeof buttonVariants>;"));

    let manifest = &export.output.manifest;
    assert_eq!(
        manifest.components.len(),
        delight_starter::components().len(),
        "every definition is exported once"
    );
    for dep in [
        "class-variance-authority@0.7.1",
        "tailwindcss@4.3.5",
        "clsx@2.1.1",
        "tailwind-merge@3.7.3",
        "@base-ui/react@1.9.0",
    ] {
        assert!(
            manifest.dependencies.contains(&dep.to_owned()),
            "{dep} in {:?}",
            manifest.dependencies
        );
    }
    assert!(manifest.node_refs.is_empty());
}

#[test]
fn design_system_lint_contract_states_rules_tokens_and_components() {
    let snapshot = seeded();
    let export = run(&snapshot);
    let contract = json_file(&export, lint::CONTRACT_PATH);
    assert_eq!(contract["format"], lint::CONTRACT_FORMAT);
    assert_eq!(contract["policySource"], "defaults");
    let rules = contract["rules"].as_array().unwrap();
    assert_eq!(rules.len(), delight_protocol::RULES.len());
    let raw = rules.iter().find(|r| r["rule"] == "no-raw-colors").unwrap();
    assert_eq!(raw["level"], "warning");
    assert_eq!(raw["checkedBy"], "@shadcn/lint");
    let primary = contract["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["cssName"] == "--primary")
        .unwrap();
    assert!(
        primary["utilities"]
            .as_array()
            .unwrap()
            .contains(&json!("bg-primary"))
    );
    let button = contract["components"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "Button")
        .unwrap();
    assert_eq!(button["import"], "@/components/ui/button");
    assert_eq!(button["cva"]["export"], "buttonVariants");
    assert!(
        button["variants"]["variant"]["options"]
            .as_array()
            .unwrap()
            .contains(&json!("destructive"))
    );
    assert!(
        !button["overrides"]["reserved"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(
        export
            .output
            .manifest
            .unverified
            .iter()
            .any(|n| n.contains("default rule levels"))
    );

    let eslint = file(&export, lint::ESLINT_PATH);
    assert!(eslint.contains("\"shadcn/no-raw-colors\": \"warn\","));
    assert!(eslint.contains("\"shadcn/no-restyle\": [\"warn\", { allow: [\"layout\"] }],"));

    // The project's own policy sets the levels.
    let policy = Policy {
        enforcement: Enforcement::Strict,
        rules: vec![
            RuleConfig {
                rule: "no-raw-colors".to_owned(),
                level: RuleLevel::Blocking,
                allow: Vec::new(),
            },
            RuleConfig {
                rule: "no-arbitrary-values".to_owned(),
                level: RuleLevel::Off,
                allow: Vec::new(),
            },
        ],
    };
    let export = export_design_system(
        &snapshot,
        &input(&snapshot),
        &ExportOptions::default(),
        Some(&policy),
    )
    .unwrap();
    let eslint = file(&export, lint::ESLINT_PATH);
    assert!(eslint.contains("\"shadcn/no-raw-colors\": \"error\","));
    assert!(eslint.contains("\"shadcn/no-arbitrary-values\": \"off\","));
    let contract = json_file(&export, lint::CONTRACT_PATH);
    assert_eq!(contract["enforcement"], "strict");
    assert_eq!(contract["policySource"], "project");
}

#[test]
fn design_system_dtcg_holds_values_modes_and_references() {
    let export = run(&seeded());
    let main = json_file(&export, dtcg::MAIN_FILE);
    let ext = &main["$extensions"]["dev.delight"];
    assert_eq!(ext["dtcgVersion"], "2025.10");

    let primary = &main["primary"];
    assert_eq!(primary["$type"], "color");
    assert_eq!(primary["$value"], "{neutral.900}");
    assert_eq!(
        primary["$extensions"]["dev.delight"]["modes"]["Dark"],
        "{neutral.200}"
    );
    assert_eq!(
        primary["$extensions"]["dev.delight"]["cssName"],
        "--primary"
    );
    assert_eq!(
        main["neutral"]["900"]["$value"],
        json!({"colorSpace": "oklch", "components": [0.205, 0.0, 0.0]})
    );
    assert_eq!(
        main["border"]["$extensions"]["dev.delight"]["modes"]["Dark"],
        json!({"colorSpace": "oklch", "components": [1.0, 0.0, 0.0], "alpha": 0.1})
    );
    assert_eq!(main["font"]["sans"]["$type"], "fontFamily");
    assert_eq!(
        main["font"]["sans"]["$value"],
        json!(["ui-sans-serif", "system-ui", "sans-serif"])
    );
    assert_eq!(main["shadow"]["xs"]["$type"], "shadow");
    assert_eq!(
        main["shadow"]["xs"]["$value"]["offsetY"],
        json!({"value": 1.0, "unit": "px"})
    );
    assert_eq!(main["shadow"]["xs"]["$value"]["inset"], json!(false));
    assert_eq!(main["shadow"]["sm"]["$value"].as_array().unwrap().len(), 2);
    assert_eq!(
        main["spacing"]["$value"],
        json!({"value": 0.25, "unit": "rem"})
    );
    assert_eq!(
        main["spacing"]["$extensions"]["dev.delight"]["modes"]["Compact"],
        json!({"value": 0.2, "unit": "rem"})
    );

    let dark = json_file(&export, "tokens/color.dark.tokens.json");
    assert_eq!(dark["primary"]["$value"], "{neutral.200}");
    assert!(
        dark.get("neutral").is_none(),
        "only the collection's own tokens"
    );

    // The starter converts without loss.
    assert_eq!(ext["lossy"], json!([]), "{:#}", ext["lossy"]);
    assert_eq!(ext["unsupported"], json!([]), "{:#}", ext["unsupported"]);
}

fn primitives(snapshot: &ExportSnapshot) -> (CollectionId, ModeId) {
    let c = snapshot
        .library
        .collections
        .iter()
        .find(|c| c.name == "Primitives")
        .unwrap();
    (c.id.clone(), c.default_mode_id.clone())
}

fn variable(
    snapshot: &ExportSnapshot,
    id: &str,
    name: &str,
    ty: VariableType,
    value: VariableValue,
) -> Variable {
    let (collection, mode) = primitives(snapshot);
    Variable {
        id: VariableId::parse(id).unwrap(),
        collection_id: collection,
        name: name.to_owned(),
        value_type: ty,
        tier: VariableTier::Primitive,
        values: BTreeMap::from([(mode, value)]),
        css_name: format!("--{}", name.replace('.', "-")),
        description: String::new(),
        revision: 1,
    }
}

fn num(value: f64, unit: Unit) -> NumberValue {
    NumberValue { value, unit }
}

#[test]
fn design_system_dtcg_lists_every_lossy_conversion() {
    let mut snapshot = seeded();
    let lossy_tokens: Vec<Variable> = vec![
        variable(
            &snapshot,
            "var_lossyem01",
            "indent.em",
            VariableType::Dimension,
            VariableValue::Dimension(num(1.5, Unit::Em)),
        ),
        variable(
            &snapshot,
            "var_lossypc01",
            "opacity.half",
            VariableType::Number,
            VariableValue::Number(num(50.0, Unit::Percent)),
        ),
        variable(
            &snapshot,
            "var_lossyun01",
            "gutter.raw",
            VariableType::Dimension,
            VariableValue::Dimension(num(12.0, Unit::None)),
        ),
        variable(
            &snapshot,
            "var_lossyfw01",
            "weight.odd",
            VariableType::FontWeight,
            VariableValue::FontWeight(num(450.5, Unit::None)),
        ),
        variable(
            &snapshot,
            "var_lossyty01",
            "text.body",
            VariableType::Typography,
            VariableValue::Typography(Typography {
                font_family: PropValue::String(StringValue {
                    value: "Inter, sans-serif".to_owned(),
                }),
                font_weight: PropValue::Number(num(400.0, Unit::None)),
                font_size: PropValue::Number(num(16.0, Unit::Px)),
                line_height: PropValue::Number(num(24.0, Unit::Px)),
                letter_spacing: PropValue::Number(num(-0.02, Unit::Em)),
            }),
        ),
        variable(
            &snapshot,
            "var_lossybp01",
            "breakpoint.tablet",
            VariableType::Dimension,
            VariableValue::Dimension(num(48.0, Unit::Rem)),
        ),
    ];
    let unsupported_tokens: Vec<Variable> = vec![
        variable(
            &snapshot,
            "var_unsupst01",
            "brand.name",
            VariableType::String,
            VariableValue::String(StringValue {
                value: "Atom".to_owned(),
            }),
        ),
        variable(
            &snapshot,
            "var_unsupbo01",
            "motion.reduced",
            VariableType::Boolean,
            VariableValue::Boolean(BoolValue { value: true }),
        ),
        variable(
            &snapshot,
            "var_unsupco01",
            "accent.named",
            VariableType::Color,
            VariableValue::Color(ColorValue {
                value: "rebeccapurple".to_owned(),
            }),
        ),
    ];
    snapshot
        .library
        .variables
        .extend(lossy_tokens.iter().cloned());
    snapshot
        .library
        .variables
        .extend(unsupported_tokens.iter().cloned());

    let export = run(&snapshot);
    let main = json_file(&export, dtcg::MAIN_FILE);
    let ext = &main["$extensions"]["dev.delight"];
    let lossy: Vec<String> = serde_json::from_value(ext["lossy"].clone()).unwrap();
    let unsupported: Vec<String> = serde_json::from_value(ext["unsupported"].clone()).unwrap();
    let mentions = |list: &[String], name: &str| {
        list.iter()
            .any(|n| n.contains(&format!("\u{201c}{name}\u{201d}")))
    };

    // Written with a loss, and listed in the token file.
    for name in ["indent.em", "opacity.half", "gutter.raw", "weight.odd"] {
        assert!(mentions(&lossy, name), "{name} not in lossy: {lossy:#?}");
        assert!(
            main.pointer(&format!("/{}", name.replace('.', "/")))
                .is_some(),
            "{name} written"
        );
    }
    let body: Vec<&String> = lossy
        .iter()
        .filter(|n| n.contains("\u{201c}text.body\u{201d}"))
        .collect();
    assert_eq!(body.len(), 2, "letter spacing and line height: {body:#?}");
    assert_eq!(main["indent"]["em"]["$type"], "number");
    assert_eq!(
        main["text"]["body"]["$value"]["letterSpacing"],
        json!({"value": -0.32, "unit": "px"})
    );
    assert_eq!(main["text"]["body"]["$value"]["lineHeight"], json!(1.5));
    assert_eq!(main["weight"]["odd"]["$value"], json!(451.0));

    // Not written at all, and listed.
    for name in ["brand.name", "motion.reduced", "accent.named"] {
        assert!(
            mentions(&unsupported, name),
            "{name} not in unsupported: {unsupported:#?}"
        );
        assert!(
            main.pointer(&format!("/{}", name.replace('.', "/")))
                .is_none(),
            "{name} left out"
        );
    }
    // Lossless tokens are not listed.
    assert!(!mentions(&lossy, "primary") && !mentions(&unsupported, "primary"));

    // Every one also reaches the manifest, and the Tailwind losses too.
    let manifest = &export.output.manifest.lossy;
    for note in lossy.iter().chain(unsupported.iter()) {
        assert!(
            manifest.iter().any(|m| m.ends_with(note.as_str())),
            "{note} not in manifest"
        );
    }
    assert!(
        manifest
            .iter()
            .any(|m| m.contains("breakpoint.tablet") && m.contains("media queries"))
    );
    assert!(
        manifest
            .iter()
            .any(|m| m.contains("text.body") && m.contains("font family"))
    );
    assert!(
        export
            .output
            .manifest
            .missing_fonts
            .contains(&"Inter".to_owned())
    );
    assert_eq!(export.report.lossy, *manifest);
}

#[test]
fn design_system_dtcg_puts_a_token_that_is_also_a_group_at_root() {
    let mut snapshot = seeded();
    snapshot.library.variables.push(variable(
        &snapshot,
        "var_spacebase",
        "space",
        VariableType::Dimension,
        VariableValue::Dimension(num(4.0, Unit::Px)),
    ));
    snapshot.library.variables.push(variable(
        &snapshot,
        "var_spacelg01",
        "space.lg",
        VariableType::Dimension,
        VariableValue::Dimension(num(24.0, Unit::Px)),
    ));
    let mut alias = variable(
        &snapshot,
        "var_gapalias1",
        "gap.default",
        VariableType::Dimension,
        VariableValue::Alias(delight_protocol::TokenRef {
            variable_id: VariableId::parse("var_spacebase").unwrap(),
        }),
    );
    alias.tier = VariableTier::Semantic;
    snapshot.library.variables.push(alias);
    let export = run(&snapshot);
    let main = json_file(&export, dtcg::MAIN_FILE);
    assert_eq!(
        main["space"]["$root"]["$value"],
        json!({"value": 4.0, "unit": "px"})
    );
    assert_eq!(
        main["space"]["lg"]["$value"],
        json!({"value": 24.0, "unit": "px"})
    );
    assert_eq!(main["gap"]["default"]["$value"], "{space.$root}");
    assert_eq!(main["gap"]["default"]["$type"], "dimension");
}

#[test]
fn design_system_reuses_existing_components_and_is_deterministic() {
    let snapshot = seeded();
    let options = ExportOptions {
        existing: Some(ExistingCodebase {
            components: vec![ExistingComponent {
                name: "Input".to_owned(),
                import_path: "@/ui/input".to_owned(),
                registry_item: None,
                variants: BTreeMap::new(),
                props: Vec::new(),
            }],
        }),
        ..ExportOptions::default()
    };
    let export = export_snapshot(&snapshot, &input(&snapshot), &options).unwrap();
    // Input is reused; nothing else imports it, so its source is not written.
    assert!(
        !export
            .output
            .files
            .iter()
            .any(|f| f.path == "src/components/ui/input.tsx")
    );
    let input = export
        .report
        .components
        .iter()
        .find(|c| c.name == "Input")
        .unwrap();
    assert!(input.reused);
    assert_eq!(input.import_path, "@/ui/input");
    let contract = json_file(&export, lint::CONTRACT_PATH);
    let input = contract["components"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "Input")
        .unwrap();
    assert_eq!(input["import"], "@/ui/input");
    assert!(
        export
            .output
            .files
            .iter()
            .any(|f| f.path == "src/components/ui/button.tsx")
    );

    let a = run(&snapshot);
    let b = run(&snapshot);
    assert_eq!(a.output, b.output);
    let mut sorted: Vec<&str> = a.output.files.iter().map(|f| f.path.as_str()).collect();
    sorted.sort_unstable();
    assert_eq!(
        sorted,
        a.output
            .files
            .iter()
            .map(|f| f.path.as_str())
            .collect::<Vec<_>>()
    );
    for f in &a.output.files {
        let contents = f.contents.as_deref().unwrap();
        assert_eq!(f.bytes, contents.len() as u64);
        assert_eq!(f.sha256, sha256_hex(contents.as_bytes()));
    }
}

#[test]
fn design_system_reports_the_version_and_open_library_issues() {
    let mut snapshot = seeded();
    let issue = |id: &str, component: bool, artboard: bool, status: &str| -> Issue {
        let mut v = json!({
            "id": id,
            "projectId": "prj_seededatom",
            "source": "delight",
            "rule": "no-raw-colors",
            "severity": "warning",
            "status": status,
            "message": "Raw color.",
            "revision": 1,
            "reportedBy": "act_linter01",
            "suggestions": [],
            "createdAt": "2026-12-18T00:00:00Z"
        });
        if component {
            v["componentId"] = json!("cmp_starterButton");
        }
        if artboard {
            v["artboardId"] = json!("ab_billing01");
        }
        serde_json::from_value(v).expect("issue parses")
    };
    snapshot.issues = vec![
        issue("iss_library01", true, false, "open"),
        issue("iss_screen001", false, true, "open"),
        issue("iss_closed001", true, false, "resolved"),
    ];
    let export = run(&snapshot);
    let ids: Vec<&str> = export
        .output
        .open_issues
        .iter()
        .map(|i| i.id.as_str())
        .collect();
    assert_eq!(ids, ["iss_library01"]);
    assert_eq!(export.report.kind, ExportKind::DesignSystem);
    assert_eq!(export.report.library_revision, 1);
    assert_eq!(export.report.modes.len(), 3);
    let report = json_file(&export, crate::REPORT_PATH);
    assert_eq!(report["kind"], "designSystem");
    assert!(report["setup"].as_array().unwrap().iter().any(|s| {
        s.as_str()
            .unwrap()
            .contains("data-color=\"dark\" (or the dark class)")
    }));

    let wrong = ExportInput {
        project_id: ProjectId::parse("prj_someoneelse").unwrap(),
        ..input(&snapshot)
    };
    assert_eq!(
        export_snapshot(&snapshot, &wrong, &ExportOptions::default())
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );
}

/// Builds the fixture app with the exported design system: copies
/// `fixtures/export-app` to a temporary folder, writes the theme, variants
/// and every component source whose packages the app has, renders a page
/// that uses the theme's utilities in both modes, and runs `tsc` and
/// `vite build`. Needs the fixture's `node_modules`, so it runs only when
/// asked: `cd fixtures/export-app && bun install`, then
/// `cargo test -p delight-export design_system -- --include-ignored`.
#[test]
#[ignore = "needs fixtures/export-app/node_modules and bun"]
#[cfg(unix)]
fn design_system_theme_builds_in_the_fixture_app() {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    let app = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/export-app");
    let modules = app.join("node_modules");
    assert!(
        modules.is_dir(),
        "run `bun install` in {} first",
        app.display()
    );
    let package: Value =
        serde_json::from_str(&std::fs::read_to_string(app.join("package.json")).unwrap()).unwrap();
    let mut installed: BTreeSet<String> = BTreeSet::new();
    for section in ["dependencies", "devDependencies"] {
        if let Some(map) = package[section].as_object() {
            installed.extend(map.keys().cloned());
        }
    }

    let dir: PathBuf = std::env::temp_dir().join(format!(
        "delight-design-system-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(dir.join("src")).unwrap();
    for name in [
        "index.html",
        "package.json",
        "tsconfig.json",
        "vite.config.ts",
        "src/index.css",
        "src/main.tsx",
    ] {
        std::fs::copy(app.join(name), dir.join(name)).unwrap();
    }
    std::os::unix::fs::symlink(&modules, dir.join("node_modules")).unwrap();

    let export = run(&seeded());
    // Component sources the app can build: every package they import is
    // installed, and every other source they import is written too.
    let sources: BTreeMap<String, &str> = export
        .output
        .files
        .iter()
        .filter(|f| f.path.starts_with("src/components/ui/"))
        .map(|f| (f.path.clone(), f.contents.as_deref().unwrap()))
        .collect();
    let mut keep: BTreeSet<String> = sources
        .iter()
        .filter(|(_, src)| {
            components::import_specifiers(src)
                .iter()
                .filter_map(|s| components::package_name(s))
                .all(|p| installed.contains(&p))
        })
        .map(|(p, _)| p.clone())
        .collect();
    loop {
        let before = keep.clone();
        keep.retain(|path| {
            components::import_specifiers(sources[path])
                .iter()
                .all(|spec| {
                    spec.strip_prefix("@/components/ui/").is_none_or(|stem| {
                        before.contains(&format!("src/components/ui/{stem}.tsx"))
                    })
                })
        });
        if keep == before {
            break;
        }
    }
    assert!(
        keep.contains("src/components/ui/button.tsx"),
        "Button builds: {keep:?}"
    );
    for f in &export.output.files {
        let write = f.path.starts_with("src/delight/")
            || f.path == "src/lib/utils.ts"
            || keep.contains(&f.path);
        if !write {
            continue;
        }
        let path = dir.join(&f.path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, f.contents.as_deref().unwrap()).unwrap();
    }
    std::fs::write(
        dir.join("src/App.tsx"),
        r#"import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/delight/variants";

export function App() {
  return (
    <main className="min-h-screen bg-background p-6 font-sans text-foreground">
      <section className="flex gap-4 rounded-lg border bg-card p-4 text-card-foreground shadow-sm">
        <h1 className="text-muted-foreground">Design system</h1>
        <Button variant="secondary">Save</Button>
        <a className={buttonVariants({ variant: "outline", size: "sm" })} href="/">
          Back
        </a>
      </section>
      <section data-color="dark" className="mt-4 rounded-md bg-background p-4 text-foreground">
        <span className="rounded-md bg-primary px-2 text-primary-foreground dark:ring-2 dark:ring-ring">
          Dark
        </span>
      </section>
      <section data-density="compact" className="mt-4 gap-2 rounded-xl p-4 shadow-xs">
        Compact
      </section>
    </main>
  );
}
"#,
    )
    .unwrap();

    let run_in = |args: &[&str]| {
        let status = Command::new("bun")
            .args(args)
            .current_dir(&dir)
            .status()
            .expect("bun runs");
        assert!(
            status.success(),
            "bun {} failed in {}",
            args.join(" "),
            dir.display()
        );
    };
    run_in(&["x", "tsc", "--noEmit"]);
    run_in(&["x", "vite", "build"]);

    let assets = dir.join("dist/assets");
    let css: String = std::fs::read_dir(&assets)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "css"))
        .map(|e| std::fs::read_to_string(e.path()).unwrap())
        .collect();
    for text in [
        "--primary:",
        "[data-color=dark]",
        ".dark",
        "[data-density=compact]",
        "bg-primary",
        "text-primary-foreground",
        "rounded-lg",
        "shadow-sm",
        "var(--radius)",
        "var(--shadow-sm)",
    ] {
        assert!(css.contains(text), "built CSS is missing {text}");
    }
    assert!(
        css.matches("--primary:").count() >= 2,
        "--primary in the Light and Dark blocks"
    );
    let _ = std::fs::remove_dir_all(&dir);
}
