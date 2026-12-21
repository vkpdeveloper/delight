//! The design system export (`kind: "designSystem"`).
//!
//! It hands a developer the project's whole visual language as files an app
//! can use, every mode included:
//!
//! - `src/delight/tokens.css`: every token as a CSS custom property, one
//!   block per collection and mode (`:root` for default modes, `.dark` and
//!   `[data-color="dark"]` for Dark, `[data-density="compact"]` and so on).
//! - `src/delight/tailwind.css`: the Tailwind CSS v4 theme mapping
//!   (`@theme inline`), the dark variant and base styles, so `bg-primary`,
//!   `rounded-lg` or `shadow-sm` follow the tokens and their modes.
//! - `src/delight/theme.css`: imports both; the one file an app imports.
//! - `src/delight/variants.ts`: every component's CVA variants.
//! - `src/components/ui/*.tsx` and `src/lib/utils.ts`: component sources.
//! - `lint/delight-lint.json` and `lint/eslint.config.mjs`: the lint
//!   contract, with rule levels, allow lists, token utilities and each
//!   component's properties, variants, slots and override rules.
//! - `tokens/*.tokens.json`: DTCG 2025.10 token data. Everything DTCG
//!   cannot hold exactly is listed as lossy or unsupported in the main
//!   file and in the manifest.
//! - `delight-export.json`: the report.

pub mod color;
pub mod css;
pub mod dtcg;
pub mod lint;
pub mod variants;

#[cfg(test)]
mod tests;

use crate::components::{self, InstanceUse, KNOWN_VERSIONS};
use crate::names::{kebab_case, sha256_hex};
use crate::{
    CheckpointRef, Export, ExportOptions, ExportReport, ExportSnapshot, REPORT_FORMAT, REPORT_PATH,
    THEME_PATH, UTILS_PATH,
};
use delight_protocol::mcp::{ExportFile, ExportInput, ExportKind, ExportManifest, ExportOutput};
use delight_protocol::{
    AssetKind, CheckStatus, CollectionId, ComponentId, Enforcement, ErrorCode, Issue, IssueStatus,
    ModeId, Policy, PropValue, ProtocolError, VariableValue,
};
use std::collections::{BTreeMap, BTreeSet};

/// Where the token stylesheet goes.
pub const TOKENS_CSS_PATH: &str = "src/delight/tokens.css";
/// Where the Tailwind theme mapping goes.
pub const TAILWIND_CSS_PATH: &str = "src/delight/tailwind.css";

const UTILS_SOURCE: &str = "import { type ClassValue, clsx } from \"clsx\";\nimport { twMerge } from \"tailwind-merge\";\n\nexport function cn(...inputs: ClassValue[]) {\n  return twMerge(clsx(inputs));\n}\n";

/// Generic families and fonts every platform has; never reported missing.
const SYSTEM_FONTS: &[&str] = &[
    "sans-serif",
    "serif",
    "monospace",
    "cursive",
    "fantasy",
    "system-ui",
    "ui-sans-serif",
    "ui-serif",
    "ui-monospace",
    "ui-rounded",
    "-apple-system",
    "blinkmacsystemfont",
    "segoe ui",
    "sfmono-regular",
    "helvetica",
    "helvetica neue",
    "arial",
    "georgia",
    "times new roman",
    "courier new",
    "menlo",
    "monaco",
    "consolas",
];

fn text_file(path: &str, contents: String) -> ExportFile {
    ExportFile {
        path: path.to_owned(),
        bytes: contents.len() as u64,
        sha256: sha256_hex(contents.as_bytes()),
        url: None,
        contents: Some(contents),
    }
}

fn push_unique(list: &mut Vec<String>, note: String) {
    if !list.contains(&note) {
        list.push(note);
    }
}

fn default_policy() -> Policy {
    Policy {
        enforcement: Enforcement::Guided,
        rules: Vec::new(),
    }
}

/// Exports the design system with Delight's default rule levels. Used by
/// [`crate::export`] for `kind: "designSystem"`.
pub fn export(
    snapshot: &ExportSnapshot,
    input: &ExportInput,
    options: &ExportOptions,
) -> Result<Export, ProtocolError> {
    export_design_system(snapshot, input, options, None)
}

/// Exports the design system. `policy` is the project's rule policy for the
/// lint contract; without it the contract states the default levels and
/// says so.
pub fn export_design_system(
    snapshot: &ExportSnapshot,
    input: &ExportInput,
    options: &ExportOptions,
    policy: Option<&Policy>,
) -> Result<Export, ProtocolError> {
    if snapshot.project.id != input.project_id {
        return Err(ProtocolError::new(
            ErrorCode::NotFound,
            format!("No project {}.", input.project_id.as_str()),
        ));
    }
    if input.kind != ExportKind::DesignSystem {
        return Err(ProtocolError::new(
            ErrorCode::InvalidRequest,
            "The design system exporter only produces designSystem exports.",
        )
        .with_next_action(
            "Use kind designSystem, or export react or tsx with the React exporter.",
        ));
    }
    let library = &snapshot.library;
    let project_name = snapshot.project.name.as_str();
    let mut files = Vec::new();
    let mut lossy: Vec<String> = Vec::new();
    let mut unverified: Vec<String> = Vec::new();

    // CSS: tokens per mode, the Tailwind mapping and the entry stylesheet.
    let (tokens_css, css_notes) = css::tokens_css(library, project_name);
    for note in css_notes {
        push_unique(&mut lossy, note);
    }
    let (tailwind_css, mappings, unmapped) = css::tailwind_css(library);
    for mapping in &mappings {
        for note in &mapping.lossy {
            push_unique(&mut lossy, note.clone());
        }
    }
    for no in &unmapped {
        if no.lossy {
            push_unique(&mut lossy, no.note.clone());
        }
    }
    files.push(text_file(TOKENS_CSS_PATH, tokens_css));
    files.push(text_file(TAILWIND_CSS_PATH, tailwind_css));
    files.push(text_file(THEME_PATH, css::theme_css(project_name)));

    // Component sources, each definition once, or reused from the codebase.
    let used: BTreeMap<ComponentId, Vec<InstanceUse>> = library
        .components
        .iter()
        .map(|c| (c.id.clone(), Vec::new()))
        .collect();
    let plan = components::plan(library, &used, options.existing.as_ref(), true);
    for (path, contents) in &plan.files {
        files.push(text_file(path, contents.clone()));
    }
    let existing = options.existing.is_some();
    if plan.needs_utils && !existing {
        files.push(text_file(UTILS_PATH, UTILS_SOURCE.to_owned()));
    }
    unverified.extend(plan.mismatches.iter().cloned());
    unverified.extend(plan.unverified.iter().cloned());

    // CVA variants.
    let definitions: Vec<_> = library.components.iter().collect();
    let (variants_source, variant_notes) = variants::variants_module(&definitions, project_name);
    for note in variant_notes {
        push_unique(&mut lossy, note);
    }
    let has_variants = variants_source.is_some();
    if let Some(source) = variants_source {
        files.push(text_file(variants::VARIANTS_PATH, source));
    }

    // Lint contract.
    let fallback = default_policy();
    let policy_given = policy.is_some();
    let policy = policy.unwrap_or(&fallback);
    let contract = lint::contract_json(
        library,
        project_name,
        policy,
        policy_given,
        &mappings,
        &plan.refs,
    );
    files.push(text_file(
        lint::CONTRACT_PATH,
        format!(
            "{}\n",
            serde_json::to_string_pretty(&contract).unwrap_or_default()
        ),
    ));
    files.push(text_file(lint::ESLINT_PATH, lint::eslint_config(policy)));
    if !policy_given {
        unverified.push(
            "The lint contract states Delight's default rule levels because this export was not given the project policy."
                .to_owned(),
        );
    }
    if policy
        .rules
        .iter()
        .any(|r| !r.allow.is_empty() && r.level != delight_protocol::RuleLevel::Off)
    {
        unverified.push(
            "Policy allow lists are in lint/delight-lint.json; the ESLint config does not pass them to @shadcn/lint, so review those findings against the list."
                .to_owned(),
        );
    }

    // DTCG token data.
    let tokens = dtcg::dtcg_files(library, project_name);
    for (path, contents) in tokens.files {
        files.push(text_file(&path, contents));
    }
    for note in &tokens.lossy {
        push_unique(&mut lossy, format!("DTCG: {note}"));
    }
    for note in &tokens.unsupported {
        push_unique(&mut lossy, format!("DTCG unsupported: {note}"));
    }

    // Fonts the tokens name that the app will not have.
    let missing_fonts = missing_fonts(snapshot);
    for asset in library.assets.iter().filter(|a| a.kind == AssetKind::Font) {
        unverified.push(format!(
            "Font asset \u{201c}{}\u{201d} is in the project but not in this export; add an @font-face for it or export React for a screen that uses it.",
            asset.name
        ));
    }

    // Dependencies.
    let mut packages: BTreeSet<String> = BTreeSet::from(["tailwindcss".to_owned()]);
    packages.extend(plan.packages.iter().cloned());
    if has_variants {
        packages.insert("class-variance-authority".to_owned());
    }
    if plan.needs_utils {
        packages.insert("clsx".to_owned());
        packages.insert("tailwind-merge".to_owned());
    }
    if !plan.files.is_empty() {
        packages.insert("react".to_owned());
        packages.insert("react-dom".to_owned());
    }
    let mut dependencies = Vec::new();
    for package in &packages {
        match KNOWN_VERSIONS
            .iter()
            .find(|(name, _)| *name == package.as_str())
        {
            Some((_, version)) => dependencies.push(format!("{package}@{version}")),
            None => {
                dependencies.push(package.clone());
                unverified.push(format!(
                    "{package} is imported by a component source but has no pinned version; pick one before installing."
                ));
            }
        }
    }

    // Checks and open findings on the library.
    let unresolved_checks = unresolved_checks(snapshot);
    unverified.extend(unresolved_checks.iter().cloned());
    let open_issues: Vec<Issue> = snapshot
        .issues
        .iter()
        .filter(|i| i.status == IssueStatus::Open)
        .filter(|i| i.component_id.is_some() || (i.artboard_id.is_none() && i.node_id.is_none()))
        .cloned()
        .collect();

    let modes: BTreeMap<CollectionId, ModeId> = library
        .collections
        .iter()
        .filter_map(|c| css::default_mode(c).map(|m| (c.id.clone(), m.id.clone())))
        .collect();
    let setup = setup_steps(snapshot, existing, &dependencies);
    let checkpoint = snapshot.checkpoint.as_ref().map(|cp| CheckpointRef {
        id: cp.id.clone(),
        name: cp.name.clone(),
    });
    let report = ExportReport {
        format: REPORT_FORMAT.to_owned(),
        project_id: snapshot.project.id.clone(),
        project_name: project_name.to_owned(),
        kind: ExportKind::DesignSystem,
        page_id: None,
        artboard_id: None,
        node_id: None,
        checkpoint,
        generation: snapshot.project.generation,
        document_revision: snapshot.project.document_revision,
        library_revision: library.revision,
        artboard_revision: None,
        entry: THEME_PATH.to_owned(),
        modes,
        node_refs: Vec::new(),
        interactions: Vec::new(),
        omitted: Vec::new(),
        components: plan.refs.clone(),
        bindings: Vec::new(),
        mismatches: plan.mismatches.clone(),
        checks: snapshot.checks.clone(),
        unresolved_checks,
        dependencies: dependencies.clone(),
        missing_fonts: missing_fonts.clone(),
        unverified: unverified.clone(),
        lossy: lossy.clone(),
        setup,
        open_issues: open_issues.iter().map(|i| i.id.clone()).collect(),
    };
    let json = serde_json::to_string_pretty(&report).map_err(|error| {
        ProtocolError::new(
            ErrorCode::Internal,
            format!("Could not write the report: {error}"),
        )
    })?;
    files.push(text_file(REPORT_PATH, format!("{json}\n")));
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files.dedup_by(|a, b| a.path == b.path);

    let output = ExportOutput {
        checkpoint_id: snapshot.checkpoint.as_ref().map(|cp| cp.id.clone()),
        files,
        manifest: ExportManifest {
            dependencies,
            components: plan.refs.iter().map(|r| r.component_id.clone()).collect(),
            missing_fonts,
            unverified,
            lossy,
            node_refs: Vec::new(),
            interactions: Vec::new(),
        },
        open_issues,
    };
    Ok(Export { output, report })
}

fn primary_family(stack: &str) -> Option<String> {
    stack
        .split(',')
        .map(|f| f.trim().trim_matches(|c| c == '"' || c == '\'').trim())
        .find(|f| !f.is_empty())
        .map(str::to_owned)
}

fn missing_fonts(snapshot: &ExportSnapshot) -> Vec<String> {
    let library = &snapshot.library;
    let mut stacks = Vec::new();
    for var in &library.variables {
        for value in var.values.values() {
            match value {
                VariableValue::FontFamily(s) => stacks.push(s.value.clone()),
                VariableValue::Typography(t) => {
                    if let PropValue::String(s) = &t.font_family {
                        stacks.push(s.value.clone());
                    }
                }
                _ => {}
            }
        }
    }
    let mut missing = BTreeSet::new();
    for stack in stacks {
        let Some(family) = primary_family(&stack) else {
            continue;
        };
        let lower = family.to_ascii_lowercase();
        if SYSTEM_FONTS.contains(&lower.as_str()) {
            continue;
        }
        let has_asset = library.assets.iter().any(|a| {
            a.kind == AssetKind::Font
                && (a.name.to_ascii_lowercase().contains(&lower)
                    || a.fallback_family
                        .as_deref()
                        .is_some_and(|f| f.eq_ignore_ascii_case(&family)))
        });
        if !has_asset {
            missing.insert(family);
        }
    }
    missing.into_iter().collect()
}

fn unresolved_checks(snapshot: &ExportSnapshot) -> Vec<String> {
    let Some(checks) = &snapshot.checks else {
        return Vec::new();
    };
    let mut notes = Vec::new();
    for (name, status) in [
        ("structure", &checks.structure),
        ("shadcn", &checks.shadcn),
        ("visual", &checks.visual),
    ] {
        let state = match status {
            CheckStatus::Passed => continue,
            CheckStatus::Failed(_) => "failed",
            CheckStatus::Pending => "still running",
            CheckStatus::Unavailable(_) => "unavailable",
            CheckStatus::Skipped(_) => "skipped",
        };
        notes.push(format!("The {name} check on this version is {state}."));
    }
    notes
}

fn setup_steps(snapshot: &ExportSnapshot, existing: bool, dependencies: &[String]) -> Vec<String> {
    let mut setup = vec![
        "Copy the files into a React app built with Vite and Tailwind CSS v4.".to_owned(),
        "Map @/ to src/ in tsconfig.json paths and in the bundler's aliases.".to_owned(),
        format!(
            "Import {THEME_PATH} after tailwindcss in your main stylesheet: @import \"tailwindcss\"; then @import \"./delight/theme.css\";."
        ),
    ];
    let mut switches = Vec::new();
    for collection in css::sorted_collections(&snapshot.library) {
        if collection.modes.len() < 2 {
            continue;
        }
        let default = css::default_mode(collection);
        for mode in &collection.modes {
            if default.is_some_and(|d| d.id == mode.id) {
                continue;
            }
            let attr = format!(
                "data-{}=\"{}\"",
                kebab_case(&collection.name),
                kebab_case(&mode.name)
            );
            if mode.name.eq_ignore_ascii_case("dark") {
                switches.push(format!("{attr} (or the dark class)"));
            } else {
                switches.push(attr);
            }
        }
    }
    if !switches.is_empty() {
        setup.push(format!(
            "Switch modes on any element with {}.",
            switches.join(", ")
        ));
    }
    if !dependencies.is_empty() {
        setup.push(format!("Install {}.", dependencies.join(" ")));
    }
    if existing {
        setup.push(
            "Components matched to your codebase are not written; review the mismatches first."
                .to_owned(),
        );
    }
    setup.push(format!(
        "To lint with the project's rules, install {} as dev dependencies and spread lint/eslint.config.mjs into your ESLint config.",
        lint::LINT_TOOLCHAIN
            .iter()
            .map(|(n, v)| format!("{n}@{v}"))
            .collect::<Vec<_>>()
            .join(" ")
    ));
    setup.push(format!(
        "Load {} in DTCG {} tools; layer a mode's file from tokens/ over it to switch modes.",
        dtcg::MAIN_FILE,
        dtcg::DTCG_VERSION
    ));
    setup
}
