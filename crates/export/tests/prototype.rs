//! Prototype interactions in the React export, on the Prototype fixture:
//! the Billing screen with screen changes, in-screen changes, scrolling, an
//! address, a key and a wait (`crates/export/fixtures/prototype.json`).

use delight_export::{Export, ExportOptions, ExportSnapshot, REPORT_PATH, export_snapshot};
use delight_protocol::mcp::{ExportInput, ExportKind, ExportOutput};
use delight_protocol::{ArtboardId, NodeId};

const SCREEN: &str = "ab_billing01";
const ENTRY: &str = "src/delight/BillingPrototype.tsx";

fn prototype() -> ExportSnapshot {
    serde_json::from_str(include_str!("../fixtures/prototype.json")).expect("fixture parses")
}

fn billing() -> ExportSnapshot {
    serde_json::from_str(include_str!("../fixtures/billing.json")).expect("fixture parses")
}

fn input(snapshot: &ExportSnapshot, kind: ExportKind, node: Option<&str>) -> ExportInput {
    ExportInput {
        project_id: snapshot.project.id.clone(),
        kind,
        checkpoint_id: None,
        artboard_id: Some(ArtboardId::parse(SCREEN).unwrap()),
        node_id: node.map(|id| NodeId::parse(id).unwrap()),
        widths: Vec::new(),
        modes: Vec::new(),
    }
}

fn react(snapshot: &ExportSnapshot) -> Export {
    export_snapshot(
        snapshot,
        &input(snapshot, ExportKind::React, None),
        &ExportOptions::default(),
    )
    .expect("export succeeds")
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

/// The source with all whitespace runs made single spaces, so checks don't
/// depend on where the printer breaks lines.
fn flat(source: &str) -> String {
    source.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The text of the source's doc comments, as one line.
fn docs(source: &str) -> String {
    let text: Vec<&str> = source
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with("/**") || line.starts_with('*'))
        .map(|line| {
            line.trim_start_matches("/**")
                .trim_end_matches("*/")
                .trim_start_matches('*')
        })
        .collect();
    flat(&text.join(" "))
}

#[test]
fn screens_without_interactions_are_written_as_before() {
    let export = react(&billing());
    let tsx = contents(&export.output, "src/delight/Billing.tsx");
    assert!(
        tsx.contains("\nexport function Billing() {\n  return (\n"),
        "{tsx}"
    );
    for absent in [
        "from \"react\"",
        "useState",
        "useEffect",
        "interface",
        "onClick",
        " && ",
        "ref=",
    ] {
        assert!(!tsx.contains(absent), "{absent} in\n{tsx}");
    }
    assert!(export.output.manifest.interactions.is_empty());
    assert!(export.report.interactions.is_empty());
    assert!(!contents(&export.output, REPORT_PATH).contains("\"interactions\""));
    // The hidden banner is still left out.
    assert!(
        export
            .report
            .omitted
            .iter()
            .any(|o| o.node_id.as_str() == "n_oldbanner1" && o.reason == "hidden")
    );
}

#[test]
fn screen_changes_become_typed_callback_props() {
    let export = react(&prototype());
    let tsx = contents(&export.output, ENTRY);
    assert!(
        tsx.contains("\nexport interface BillingPrototypeProps {\n"),
        "{tsx}"
    );
    assert!(
        tsx.contains("\n  onLogoHover?: (active: boolean) => void;\n"),
        "{tsx}"
    );
    assert!(
        tsx.contains("\n  onUpgradeThePlan?: () => void;\n"),
        "{tsx}"
    );
    assert!(
        tsx.contains("\n  onSaveButtonClick?: () => void;\n"),
        "{tsx}"
    );
    assert!(
        tsx.contains(
            "\nexport function BillingPrototype({\n  onLogoHover,\n  onUpgradeThePlan,\n  onSaveButtonClick,\n}: BillingPrototypeProps) {\n"
        ),
        "{tsx}"
    );
    assert!(
        tsx.contains("\nexport default BillingPrototype;\n"),
        "{tsx}"
    );

    // The doc comment is the interaction's sentence.
    let docs = docs(tsx);
    assert!(
        docs.contains(
            "Click \u{201c}Upgrade button\u{201d} → go to Settings (push from the right). Means: Upgrade the plan."
        ),
        "{docs}"
    );
    assert!(
        docs.contains("undone after. Called with true when it starts and false when it ends."),
        "{docs}"
    );
    let flat = flat(tsx);
    // While hovering calls back when it starts and when it ends.
    assert!(
        flat.contains("onMouseEnter={() => onLogoHover?.(true)}"),
        "{tsx}"
    );
    assert!(
        flat.contains("onMouseLeave={() => onLogoHover?.(false)}"),
        "{tsx}"
    );
    // A click that does two things runs both, in order.
    assert!(
        flat.contains(
            "onClick={() => { onUpgradeThePlan?.(); setStatusBadgeVariant(\"default\"); }}"
        ),
        "{tsx}"
    );
    assert!(
        flat.contains(
            "onClick={() => { setOldBannerVisible((visible) => !visible); onSaveButtonClick?.(); }}"
        ),
        "{tsx}"
    );

    let manifest = &export.output.manifest.interactions;
    assert_eq!(manifest.len(), 12, "{manifest:#?}");
    assert_eq!(export.report.interactions, *manifest);
    let handler = |node: &str, action: &str| {
        manifest
            .iter()
            .find(|i| i.node_id.as_str() == node && i.interaction.action.name() == action)
            .unwrap_or_else(|| panic!("no {action} on {node}"))
            .handler
            .clone()
    };
    assert_eq!(
        handler("n_upgrade001", "navigate").as_deref(),
        Some("onUpgradeThePlan")
    );
    assert_eq!(
        handler("n_logo0001", "openOverlay").as_deref(),
        Some("onLogoHover")
    );
    assert_eq!(
        handler("n_save000001", "back").as_deref(),
        Some("onSaveButtonClick")
    );
    for (node, action) in [
        ("n_upgrade001", "set"),
        ("n_save000001", "toggleVisibility"),
        ("n_title0001", "scrollTo"),
        ("n_desc00001", "openUrl"),
        ("n_page0001", "hide"),
    ] {
        assert_eq!(handler(node, action), None, "{node} {action}");
    }
    let upgrade = manifest
        .iter()
        .find(|i| i.node_id.as_str() == "n_upgrade001")
        .unwrap();
    assert_eq!(
        upgrade.summary,
        "Click \u{201c}Upgrade button\u{201d} → go to Settings (push from the right). Means: Upgrade the plan"
    );
    assert!(contents(&export.output, REPORT_PATH).contains("\"handler\": \"onUpgradeThePlan\""));
}

#[test]
fn in_screen_changes_become_local_state() {
    let export = react(&prototype());
    let tsx = contents(&export.output, ENTRY);
    assert!(
        tsx.contains("\nimport { useEffect, useRef, useState } from \"react\";\n"),
        "{tsx}"
    );
    // State in the order the layers come, with the design's values.
    let states = [
        "\n  const [oldBannerVisible, setOldBannerVisible] = useState(false);\n",
        "\n  const [statusBadgeVariant, setStatusBadgeVariant] = useState<\"default\" | \"secondary\" | \"outline\">(\"secondary\");\n",
        "\n  const [saveButtonDisabled, setSaveButtonDisabled] = useState(false);\n",
    ];
    let mut last = 0;
    for state in states {
        let at = tsx
            .find(state)
            .unwrap_or_else(|| panic!("{state} is missing from\n{tsx}"));
        assert!(at > last, "{state} is out of order in\n{tsx}");
        last = at;
    }
    // A plain element gets a typed ref; a component gets a callback ref.
    assert!(
        tsx.contains("\n  const headerRef = useRef<HTMLElement>(null);\n"),
        "{tsx}"
    );
    assert!(
        tsx.contains("\n  const paymentCardRef = useRef<HTMLElement | null>(null);\n"),
        "{tsx}"
    );

    let flat = flat(tsx);
    for expected in [
        // set and toggle pass the state to the instance.
        "<Badge variant={statusBadgeVariant}>Active</Badge>",
        "disabled={saveButtonDisabled}",
        "onMouseEnter={() => setSaveButtonDisabled((value) => !value)}",
        "onMouseLeave={() => setSaveButtonDisabled((value) => !value)}",
        // A hidden layer an interaction can show is exported, hidden at
        // first.
        "{oldBannerVisible && (",
        "Plans change on January 1.",
        // scrollTo scrolls a ref into view.
        "onClick={() => paymentCardRef.current?.scrollIntoView({ behavior: \"smooth\" })}",
        "ref={(element) => { paymentCardRef.current = element; }}",
        "<header ref={headerRef}",
        "onClick={() => headerRef.current?.scrollIntoView({ behavior: \"smooth\" })}",
        // openUrl opens a new tab without handing it this page.
        "onClick={() => window.open(\"https://example.com/help\", \"_blank\", \"noopener,noreferrer\")}",
    ] {
        assert!(flat.contains(expected), "{expected} is missing from\n{tsx}");
    }
    // The key and the wait are effects on the window.
    assert!(
        tsx.contains(
            "      if (event.key === \"Escape\") {\n        setOldBannerVisible(false);\n      }\n"
        ),
        "{tsx}"
    );
    assert!(
        tsx.contains("    window.addEventListener(\"keydown\", handleKeyDown);\n"),
        "{tsx}"
    );
    assert!(
        tsx.contains(
            "    return () => window.removeEventListener(\"keydown\", handleKeyDown);\n  }, []);\n"
        ),
        "{tsx}"
    );
    assert!(
        tsx.contains(
            "    const timer = window.setTimeout(() => {\n      setStatusBadgeVariant(\"outline\");\n    }, 2000);\n    return () => window.clearTimeout(timer);\n  }, []);\n"
        ),
        "{tsx}"
    );

    // The banner is written, so it is no longer reported as left out.
    assert!(
        !export
            .report
            .omitted
            .iter()
            .any(|o| o.node_id.as_str() == "n_oldbanner1"),
        "{:?}",
        export.report.omitted
    );
    let lossy = &export.output.manifest.lossy;
    assert!(
        lossy.iter().all(|note| !note.contains("hidden layer")),
        "{lossy:?}"
    );
    assert!(
        lossy.iter().any(|note| note
            == "\u{201c}Price\u{201d} shows or hides a layer that is on another screen, so it does nothing in the export."),
        "{lossy:?}"
    );
    let unverified = &export.output.manifest.unverified;
    assert!(
        unverified.iter().any(|note| note
            .starts_with("\u{201c}Title\u{201d} responds to clicks but is a plain element")),
        "{unverified:?}"
    );
    assert!(
        unverified.iter().any(|note| note
            == "\u{201c}Payment card\u{201d} is scrolled to with a ref; check that its component passes ref to its element."),
        "{unverified:?}"
    );
}

#[test]
fn node_refs_point_at_their_elements() {
    let export = react(&prototype());
    let tsx = contents(&export.output, ENTRY);
    let lines: Vec<&str> = tsx.lines().collect();
    let refs = &export.output.manifest.node_refs;
    assert!(
        refs.iter().any(|r| r.node_id.as_str() == "n_oldbanner1"),
        "{refs:#?}"
    );
    for node_ref in refs {
        let line = lines[node_ref.line as usize - 1];
        let rest: String = line.chars().skip(node_ref.column as usize - 1).collect();
        if node_ref.element == "#text" {
            assert!(!rest.trim().is_empty(), "{node_ref:?} at {line:?}");
        } else {
            assert!(
                rest.starts_with(&format!("<{}", node_ref.element)),
                "{node_ref:?} points at {rest:?}"
            );
        }
    }
}

#[test]
fn a_single_layer_export_takes_its_own_callbacks() {
    let snapshot = prototype();
    let export = export_snapshot(
        &snapshot,
        &input(&snapshot, ExportKind::Tsx, Some("n_plancard01")),
        &ExportOptions::default(),
    )
    .expect("export succeeds");
    let tsx = contents(&export.output, "src/delight/PlanCard.tsx");
    assert!(
        tsx.contains("\nimport { useState } from \"react\";\n"),
        "{tsx}"
    );
    assert!(
        tsx.contains("\nexport interface PlanCardProps {\n"),
        "{tsx}"
    );
    assert!(
        tsx.contains("\nexport function PlanCard({ onUpgradeThePlan }: PlanCardProps) {\n"),
        "{tsx}"
    );
    // Only interactions inside the layer count.
    for absent in [
        "onLogoHover",
        "saveButtonDisabled",
        "useEffect",
        "onMouseEnter",
    ] {
        assert!(!tsx.contains(absent), "{absent} in\n{tsx}");
    }
    let nodes: Vec<&str> = export
        .output
        .manifest
        .interactions
        .iter()
        .map(|i| i.node_id.as_str())
        .collect();
    assert_eq!(
        nodes,
        [
            "n_price00001",
            "n_statusdot1",
            "n_upgrade001",
            "n_upgrade001"
        ]
    );
    let lossy = &export.output.manifest.lossy;
    assert!(
        lossy.iter().any(|note| note
            == "\u{201c}Status dot\u{201d} changes a layer that is not part of this export, so it does nothing in the export."),
        "{lossy:?}"
    );
}

#[test]
fn callbacks_with_the_same_intent_are_shared() {
    let mut snapshot = prototype();
    let save = snapshot
        .nodes
        .iter_mut()
        .find(|n| n.id.as_str() == "n_save000001")
        .unwrap();
    for interaction in &mut save.interactions {
        if interaction.action.name() == "back" {
            interaction.intent = Some("Upgrade the plan".to_owned());
        }
    }
    let export = react(&snapshot);
    let tsx = contents(&export.output, ENTRY);
    assert_eq!(
        tsx.matches("onUpgradeThePlan?: () => void;").count(),
        1,
        "{tsx}"
    );
    assert!(!tsx.contains("onUpgradeThePlan2"), "{tsx}");
    assert!(!tsx.contains("onSaveButtonClick"), "{tsx}");
    // One doc comment carries both sentences.
    let docs = docs(tsx);
    assert!(
        docs.contains(
            "Means: Upgrade the plan. Click \u{201c}Save button\u{201d} → go back. Means: Upgrade the plan."
        ),
        "{docs}"
    );
    let handlers: Vec<Option<&str>> = export
        .output
        .manifest
        .interactions
        .iter()
        .filter(|i| {
            i.interaction.action.name() == "navigate" || i.interaction.action.name() == "back"
        })
        .map(|i| i.handler.as_deref())
        .collect();
    assert_eq!(
        handlers,
        [Some("onUpgradeThePlan"), Some("onUpgradeThePlan")]
    );
}
