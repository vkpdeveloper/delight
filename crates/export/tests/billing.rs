//! Acceptance tests for the React export, on the Billing fixture: a screen
//! with cards, a badge, a form, an image, tokens with Light and Dark modes,
//! a hidden layer, an unused component and findings on several artboards.

use delight_export::{
    ExistingCodebase, ExistingComponent, ExportOptions, ExportSnapshot, REPORT_PATH, export,
    export_snapshot,
};
use delight_protocol::mcp::{ExportInput, ExportKind, ExportOutput};
use delight_protocol::{
    ArtboardId, CheckpointId, CollectionId, ErrorCode, IssueId, ModeId, NodeId, ProjectId,
};
use std::collections::{BTreeMap, BTreeSet};

const BILLING: &str = "ab_billing01";

fn snapshot() -> ExportSnapshot {
    serde_json::from_str(include_str!("../fixtures/billing.json")).expect("fixture parses")
}

fn react_input(snapshot: &ExportSnapshot) -> ExportInput {
    ExportInput {
        project_id: snapshot.project.id.clone(),
        kind: ExportKind::React,
        checkpoint_id: None,
        artboard_id: Some(ArtboardId::parse(BILLING).unwrap()),
        node_id: None,
        widths: Vec::new(),
        modes: Vec::new(),
    }
}

fn contents<'a>(output: &'a ExportOutput, path: &str) -> &'a str {
    output
        .files
        .iter()
        .find(|f| f.path == path)
        .unwrap_or_else(|| panic!("{path} is missing"))
        .contents
        .as_deref()
        .unwrap_or_else(|| panic!("{path} has no contents"))
}

fn paths(output: &ExportOutput) -> Vec<&str> {
    output.files.iter().map(|f| f.path.as_str()).collect()
}

#[test]
fn react_export_writes_the_screen_its_components_theme_and_assets() {
    let snapshot = snapshot();
    let export = export_snapshot(
        &snapshot,
        &react_input(&snapshot),
        &ExportOptions::default(),
    )
    .expect("export succeeds");
    let logo = snapshot
        .library
        .assets
        .iter()
        .find(|a| a.id.as_str() == "ast_logo0001")
        .unwrap();
    let logo_path = format!("public/assets/acme-logo-{}.svg", &logo.sha256[..8]);
    assert_eq!(
        paths(&export.output),
        [
            REPORT_PATH,
            logo_path.as_str(),
            "src/components/ui/badge.tsx",
            "src/components/ui/button.tsx",
            "src/components/ui/card.tsx",
            "src/components/ui/input.tsx",
            "src/components/ui/label.tsx",
            "src/delight/Billing.tsx",
            "src/delight/theme.css",
            "src/lib/utils.ts",
        ]
    );
    assert_eq!(export.report.entry, "src/delight/Billing.tsx");
    let logo_svg = contents(&export.output, &logo_path);
    assert!(
        logo_svg.contains("fill=\"none\">\n  <title>Acme</title>\n  <rect"),
        "{logo_svg}"
    );

    let tsx = contents(&export.output, "src/delight/Billing.tsx");
    assert!(tsx.contains("export function Billing() {"), "{tsx}");
    assert!(tsx.contains("export default Billing;"), "{tsx}");
    assert!(tsx.contains(
        "import {\n  Card,\n  CardContent,\n  CardDescription,\n  CardFooter,\n  CardHeader,\n  CardTitle,\n} from \"@/components/ui/card\";"
    ));
    assert!(tsx.contains("import { Button } from \"@/components/ui/button\";"));
    assert!(tsx.contains("<main"), "{tsx}");
    assert!(tsx.contains("<h1"), "{tsx}");
    // Attributes may sit one per line, as a formatter would put them.
    let flat = tsx.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(
        flat.contains(
            "<Button size=\"lg\" label=\"Upgrade plan\" className=\"w-full md:w-fit\" />"
        ),
        "{tsx}"
    );
    assert!(
        flat.contains("<Button variant=\"outline\" label=\"Save card\" />"),
        "{tsx}"
    );
    assert!(
        tsx.contains("<Badge variant=\"secondary\">Active</Badge>"),
        "{tsx}"
    );
    assert!(tsx.contains("{\"Taxes & fees included.\"}"), "{tsx}");
    assert!(tsx.contains("placeholder=\"Ada Lovelace\""), "{tsx}");
    assert!(tsx.contains("aria-label=\"Name on card\""), "{tsx}");
    assert!(tsx.contains(&format!(
        "src=\"/assets/acme-logo-{}.svg\"",
        &logo.sha256[..8]
    )));
    assert!(tsx.contains("alt=\"Acme\""), "{tsx}");
    assert!(tsx.contains("<form"), "{tsx}");
    assert!(tsx.contains("gap-(--space-6)"), "{tsx}");
    assert!(tsx.contains("md:grid-cols-2"), "{tsx}");
    assert!(tsx.contains("aria-hidden=\"true\""), "{tsx}");
    assert!(tsx.contains("rounded-full"), "{tsx}");

    // No canvas coordinates, node IDs or other editor metadata.
    for leak in [
        "2417",
        "-803",
        "data-id",
        "data-node",
        "n_",
        "ab_",
        "cmp_",
        "var_",
        "ast_",
        "Old banner",
        "Plans change",
    ] {
        assert!(
            !tsx.contains(leak),
            "the screen source contains {leak:?}:\n{tsx}"
        );
    }

    // The unused Dialog stays out.
    assert!(!paths(&export.output).iter().any(|p| p.contains("dialog")));
    assert!(
        !export
            .output
            .manifest
            .components
            .iter()
            .any(|c| c.as_str() == "cmp_dialog001")
    );
    assert_eq!(export.output.manifest.components.len(), 10);

    let utils = contents(&export.output, "src/lib/utils.ts");
    assert!(utils.contains("export function cn("));
}

#[test]
fn every_visible_layer_maps_back_to_its_source_line() {
    let snapshot = snapshot();
    let export = export_snapshot(
        &snapshot,
        &react_input(&snapshot),
        &ExportOptions::default(),
    )
    .unwrap();
    let tsx = contents(&export.output, &export.report.entry);
    let lines: Vec<&str> = tsx.lines().collect();

    let hidden: BTreeSet<&str> = ["n_oldbanner1", "n_oldbantxt1"].into();
    let expected: BTreeSet<&str> = snapshot
        .nodes
        .iter()
        .filter(|n| n.artboard_id.as_str() == BILLING && !hidden.contains(n.id.as_str()))
        .map(|n| n.id.as_str())
        .collect();
    let mapped: BTreeSet<&str> = export
        .report
        .node_refs
        .iter()
        .map(|r| r.node_id.as_str())
        .collect();
    assert_eq!(mapped, expected);
    assert_eq!(export.report.node_refs.len(), expected.len());

    for r in &export.report.node_refs {
        assert_eq!(r.file, export.report.entry);
        let line = lines[r.line as usize - 1];
        let at: String = line.chars().skip(r.column as usize - 1).collect();
        if r.element == "#text" {
            assert!(
                !at.starts_with('<'),
                "{} should point at text, found {at:?}",
                r.name
            );
        } else {
            assert!(
                at.starts_with(&format!("<{}", r.element)),
                "{} should point at <{}>, found {at:?}",
                r.name,
                r.element
            );
        }
    }

    let omitted: Vec<&str> = export
        .report
        .omitted
        .iter()
        .map(|o| o.node_id.as_str())
        .collect();
    assert_eq!(omitted, ["n_oldbanner1"]);
    assert!(
        export
            .output
            .manifest
            .lossy
            .iter()
            .any(|l| l.contains("hidden") && l.contains("Old banner")),
        "{:?}",
        export.output.manifest.lossy
    );
}

#[test]
fn manifest_names_dependencies_fonts_unverified_behavior_and_open_issues() {
    let snapshot = snapshot();
    let export = export_snapshot(
        &snapshot,
        &react_input(&snapshot),
        &ExportOptions::default(),
    )
    .unwrap();
    let manifest = &export.output.manifest;
    assert_eq!(manifest.node_refs, export.report.node_refs);
    assert!(!manifest.node_refs.is_empty());
    assert_eq!(
        manifest.dependencies,
        [
            "@base-ui/react@1.9.0",
            "class-variance-authority@0.7.1",
            "clsx@2.1.1",
            "react@19.3.1",
            "react-dom@19.3.1",
            "tailwind-merge@3.7.3",
            "tailwindcss@4.3.5",
        ]
    );
    assert_eq!(
        manifest.missing_fonts.len(),
        1,
        "{:?}",
        manifest.missing_fonts
    );
    assert!(manifest.missing_fonts[0].starts_with("Inter:"));
    assert!(manifest.missing_fonts[0].contains("system-ui"));

    // Checks that did not pass come first, then behavior that needs app logic.
    assert!(
        manifest.unverified[0].contains("lint_runner_missing"),
        "{:?}",
        manifest.unverified
    );
    assert!(
        manifest.unverified[1].contains("had not finished"),
        "{:?}",
        manifest.unverified
    );
    assert!(manifest.unverified.iter().any(|u| u.contains("Card form")));
    assert!(manifest.unverified.iter().any(|u| u.contains("loading")));
    assert_eq!(export.report.unresolved_checks.len(), 2);

    // Only open findings on what was exported.
    let open: Vec<&str> = export
        .output
        .open_issues
        .iter()
        .map(|i| i.id.as_str())
        .collect();
    assert_eq!(open, ["iss_upgradecontrast"]);
    assert_eq!(
        export.report.open_issues,
        [IssueId::parse("iss_upgradecontrast").unwrap()]
    );

    // Token bindings are reported with their CSS names.
    assert!(export.report.bindings.iter().any(|b| {
        b.node_id.as_str() == "n_cards0001"
            && b.property.as_str() == "gap"
            && b.css_name.as_deref() == Some("--space-6")
    }));
}

#[test]
fn theme_carries_every_mode_and_maps_colors_for_tailwind() {
    let snapshot = snapshot();
    let export = export_snapshot(
        &snapshot,
        &react_input(&snapshot),
        &ExportOptions::default(),
    )
    .unwrap();
    let css = contents(&export.output, "src/delight/theme.css");
    assert!(
        css.contains("@custom-variant dark (&:where(.dark, .dark *));"),
        "{css}"
    );
    assert!(css.contains(":root {\n"), "{css}");
    assert!(css.contains("  --primary: var(--indigo-600);\n"), "{css}");
    assert!(css.contains(".dark,\n[data-color=\"dark\"] {\n"), "{css}");
    assert!(css.contains("  --primary: var(--indigo-400);\n"), "{css}");
    assert!(css.contains("  --space-6: 24px;\n"), "{css}");
    assert!(css.contains("@theme inline {\n"), "{css}");
    assert!(
        css.contains("  --color-primary: var(--primary);\n"),
        "{css}"
    );
    assert!(
        css.contains("  --color-muted-foreground: var(--muted-foreground);\n"),
        "{css}"
    );
    // The font cannot be embedded, so no @font-face is written for it.
    assert!(!css.contains("@font-face"), "{css}");
}

#[test]
fn chosen_modes_select_on_the_root() {
    let snapshot = snapshot();
    let mut input = react_input(&snapshot);
    input.modes = vec![BTreeMap::from([(
        CollectionId::parse("col_color0001").unwrap(),
        ModeId::parse("mode_dark0001").unwrap(),
    )])];
    let export = export_snapshot(&snapshot, &input, &ExportOptions::default()).unwrap();
    let tsx = contents(&export.output, &export.report.entry);
    let flat = tsx.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(
        flat.contains("<div data-color=\"dark\" className=\"dark min-h-full w-full bg-background text-foreground\""),
        "{tsx}"
    );
    assert_eq!(
        export
            .report
            .modes
            .get(&CollectionId::parse("col_color0001").unwrap()),
        Some(&ModeId::parse("mode_dark0001").unwrap())
    );
}

#[test]
fn files_are_deterministic_and_hashed() {
    let snapshot = snapshot();
    let input = react_input(&snapshot);
    let first = export_snapshot(&snapshot, &input, &ExportOptions::default()).unwrap();
    let second = export_snapshot(&snapshot, &input, &ExportOptions::default()).unwrap();
    assert_eq!(first, second);
    for file in &first.output.files {
        let text = file
            .contents
            .as_deref()
            .expect("every fixture file is text");
        assert_eq!(file.bytes, text.len() as u64, "{}", file.path);
        assert_eq!(
            file.sha256,
            delight_export::names::sha256_hex(text.as_bytes()),
            "{}",
            file.path
        );
        assert!(file.url.is_none());
    }
    let report: serde_json::Value =
        serde_json::from_str(contents(&first.output, REPORT_PATH)).unwrap();
    assert_eq!(report["format"], "delight-export/1");
    assert_eq!(report["entry"], "src/delight/Billing.tsx");
    assert!(
        report["nodeRefs"]
            .as_array()
            .is_some_and(|refs| !refs.is_empty())
    );
}

#[test]
fn existing_codebase_reuses_components_and_lists_mismatches_first() {
    let snapshot = snapshot();
    let options = ExportOptions {
        existing: Some(ExistingCodebase {
            components: vec![ExistingComponent {
                name: "Button".to_owned(),
                import_path: "@/ui/button".to_owned(),
                registry_item: Some("@shadcn/button".to_owned()),
                variants: BTreeMap::from([
                    (
                        "variant".to_owned(),
                        vec!["default".to_owned(), "secondary".to_owned()],
                    ),
                    (
                        "size".to_owned(),
                        vec!["default".to_owned(), "sm".to_owned()],
                    ),
                ]),
                props: vec!["label".to_owned(), "disabled".to_owned()],
            }],
        }),
        ..ExportOptions::default()
    };
    let export = export_snapshot(&snapshot, &react_input(&snapshot), &options).unwrap();
    let tsx = contents(&export.output, &export.report.entry);
    assert!(
        tsx.contains("import { Button } from \"@/ui/button\";"),
        "{tsx}"
    );
    assert!(!paths(&export.output).contains(&"src/components/ui/button.tsx"));
    assert!(!paths(&export.output).contains(&"src/lib/utils.ts"));
    assert!(paths(&export.output).contains(&"src/components/ui/card.tsx"));

    let unverified = &export.output.manifest.unverified;
    assert_eq!(export.report.mismatches.len(), 2, "{unverified:?}");
    assert!(unverified[0].contains("Upgrade button") && unverified[0].contains("lg"));
    assert!(unverified[1].contains("Save button") && unverified[1].contains("outline"));
    let button = export
        .report
        .components
        .iter()
        .find(|c| c.name == "Button")
        .unwrap();
    assert!(button.reused);
    assert_eq!(button.file, None);
}

#[test]
fn tsx_export_writes_one_layer() {
    let snapshot = snapshot();
    let input = ExportInput {
        kind: ExportKind::Tsx,
        artboard_id: None,
        node_id: Some(NodeId::parse("n_plancard01").unwrap()),
        ..react_input(&snapshot)
    };
    let export = export_snapshot(&snapshot, &input, &ExportOptions::default()).unwrap();
    assert_eq!(
        paths(&export.output),
        [REPORT_PATH, "src/delight/PlanCard.tsx"]
    );
    let tsx = contents(&export.output, "src/delight/PlanCard.tsx");
    assert!(tsx.contains("export function PlanCard() {"), "{tsx}");
    assert!(tsx.contains("from \"@/components/ui/card\";"), "{tsx}");
    assert!(
        tsx.contains("<Badge variant=\"secondary\">Active</Badge>"),
        "{tsx}"
    );
    assert!(!tsx.contains("Payment method"), "{tsx}");
    let open: Vec<&str> = export
        .output
        .open_issues
        .iter()
        .map(|i| i.id.as_str())
        .collect();
    assert_eq!(open, ["iss_upgradecontrast"]);
}

#[test]
fn errors_name_what_is_wrong() {
    let snapshot = snapshot();
    let base = react_input(&snapshot);
    let options = ExportOptions::default();

    let no_artboard = ExportInput {
        artboard_id: None,
        ..base.clone()
    };
    let error = export_snapshot(&snapshot, &no_artboard, &options).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidRequest);
    assert!(error.details.next_action.is_some());

    let png = ExportInput {
        kind: ExportKind::Png,
        ..base.clone()
    };
    assert_eq!(
        export_snapshot(&snapshot, &png, &options).unwrap_err().code,
        ErrorCode::UnsupportedFormat
    );

    let other_project = ExportInput {
        project_id: ProjectId::parse("prj_someoneelse").unwrap(),
        ..base.clone()
    };
    assert_eq!(
        export_snapshot(&snapshot, &other_project, &options)
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );

    let missing_artboard = ExportInput {
        artboard_id: Some(ArtboardId::parse("ab_missing01").unwrap()),
        ..base.clone()
    };
    assert_eq!(
        export_snapshot(&snapshot, &missing_artboard, &options)
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );

    let missing_checkpoint = ExportInput {
        checkpoint_id: Some(CheckpointId::parse("cp_missing01").unwrap()),
        ..base.clone()
    };
    assert_eq!(
        export(&snapshot, &missing_checkpoint, &options)
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );

    let checkpoint = ExportInput {
        checkpoint_id: Some(CheckpointId::parse("cp_billingok01").unwrap()),
        ..base
    };
    let export = export(&snapshot, &checkpoint, &options).unwrap();
    assert_eq!(
        export.output.checkpoint_id,
        Some(CheckpointId::parse("cp_billingok01").unwrap())
    );
    let tsx = contents(&export.output, &export.report.entry);
    assert!(tsx.contains("checkpoint \"Billing approved\""), "{tsx}");
}
