//! The `@shadcn/lint` adapter. A fake ESLint stands in for the real one so
//! the mapping, timeouts and crashes are tested without the toolchain; the
//! last test runs the real pinned toolchain that `bun install` sets up.

mod common;

use common::{ARTBOARD, BUTTON, artboard, context, library};
use delight_lint::shadcn::{
    LINT_RUNNER_FAILED, LINT_RUNNER_MISSING, LINT_RUNNER_TIMEOUT, SHADCN_LINT_VERSION,
    bundled_toolchain,
};
use delight_lint::{RunnerConfig, ShadcnLint};
use delight_protocol::{
    CheckFailed, CheckNotRun, CheckStatus, ComponentId, ErrorCode, IssueSource, NodeId, Severity,
};
use std::path::{Path, PathBuf};
use std::time::Duration;

const PAGE: &str = "<Button data-id=\"n_save0001\" className=\"bg-blue-600\">Save</Button>";

/// Bun or Node on `PATH`, for running the fake ESLint.
fn runtime() -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    ["bun", "node"].iter().find_map(|name| {
        std::env::split_paths(&paths)
            .map(|dir| dir.join(name))
            .find(|candidate| candidate.is_file())
    })
}

/// A toolchain folder shaped like the real one, whose ESLint is `script`.
fn fake_toolchain(dir: &Path, version: &str, script: &str) {
    let shadcn = dir.join("node_modules/@shadcn/lint");
    let eslint = dir.join("node_modules/eslint/bin");
    std::fs::create_dir_all(&shadcn).expect("toolchain");
    std::fs::create_dir_all(&eslint).expect("toolchain");
    std::fs::write(
        shadcn.join("package.json"),
        format!("{{\"name\":\"@shadcn/lint\",\"version\":\"{version}\"}}"),
    )
    .expect("manifest");
    std::fs::write(
        dir.join("node_modules/eslint/package.json"),
        "{\"name\":\"eslint\",\"type\":\"commonjs\"}",
    )
    .expect("manifest");
    std::fs::write(eslint.join("eslint.js"), script).expect("script");
}

/// Reports one `shadcn/no-restyle` error on the Button in the generated
/// page, after a line of noise, plus a message without a rule.
const REPORTING: &str = r#"
const fs = require("fs");
const page = fs.readFileSync("src/page.tsx", "utf8");
const lines = page.split("\n");
const index = lines.findIndex((line) => line.includes("<Button"));
const column = lines[index].indexOf("<Button") + 1;
const ok = fs.existsSync("components.json") && fs.existsSync("src/components/ui/button.tsx")
  && page.includes('from "@/components/ui/button"');
const report = [{
  filePath: "src/page.tsx",
  messages: [
    { ruleId: ok ? "shadcn/no-restyle" : "setup/missing", severity: 2, message: "Button is restyled with bg-blue-600.", line: index + 1, column },
    { ruleId: null, severity: 1, message: "Unused eslint-disable directive." }
  ]
}];
process.stdout.write("Linting 1 file\n" + JSON.stringify(report));
process.exit(1);
"#;

const CLEAN: &str = r#"
process.stdout.write(JSON.stringify([{ filePath: "src/page.tsx", messages: [] }]));
"#;

const CRASHING: &str = r#"
process.stderr.write("Oops! Something went wrong.\nTypeError: boom\n");
process.exit(2);
"#;

const FATAL: &str = r#"
process.stdout.write(JSON.stringify([{ filePath: "src/page.tsx", messages: [
  { ruleId: null, fatal: true, severity: 2, message: "Parsing error: Unexpected token", line: 6, column: 3 }
] }]));
process.exit(1);
"#;

const HANGING: &str = r#"
setTimeout(() => {}, 120000);
"#;

fn unavailable(reason: &str) -> CheckStatus {
    CheckStatus::Unavailable(CheckNotRun {
        reason: reason.to_owned(),
    })
}

#[test]
fn no_runner_is_unavailable_never_passed() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let report = ShadcnLint::disabled().run(&ctx, ctx.target(&board), PAGE);
    assert_eq!(report.status, unavailable(LINT_RUNNER_MISSING));
    assert!(report.issues.is_empty());
    assert!(report.is_current(PAGE, 5));
    assert!(!report.is_current(PAGE, 6));
    assert!(!report.is_current("<Button>Save</Button>", 5));
    let error = report.error().expect("unavailable is an error");
    assert_eq!(error.code, ErrorCode::LintUnavailable);
}

#[test]
fn a_missing_or_unpinned_toolchain_is_unavailable() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let dir = tempfile::tempdir().expect("tempdir");
    let runtime = std::env::current_exe().expect("exe");

    let empty = RunnerConfig::new(&runtime, dir.path());
    let report = ShadcnLint::new(empty).run(&ctx, ctx.target(&board), PAGE);
    assert_eq!(report.status, unavailable(LINT_RUNNER_MISSING));
    assert!(
        report
            .detail
            .as_deref()
            .unwrap_or("")
            .contains("@shadcn/lint")
    );

    fake_toolchain(dir.path(), "0.1.0", CLEAN);
    let config = RunnerConfig::new(&runtime, dir.path());
    let error = config.verify().expect_err("unpinned version");
    assert!(error.contains(SHADCN_LINT_VERSION), "{error}");

    let missing_runtime = RunnerConfig::new(dir.path().join("no-such-runtime"), dir.path());
    assert!(missing_runtime.verify().is_err());
}

#[test]
fn eslint_findings_map_to_nodes_and_components() {
    let Some(runtime) = runtime() else {
        eprintln!("skipped: neither bun nor node is on PATH");
        return;
    };
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let dir = tempfile::tempdir().expect("tempdir");
    fake_toolchain(dir.path(), SHADCN_LINT_VERSION, REPORTING);
    let lint = ShadcnLint::new(RunnerConfig::new(runtime, dir.path()));
    let report = lint.run(&ctx, ctx.target(&board), PAGE);

    assert_eq!(
        report.status,
        CheckStatus::Failed(CheckFailed { issue_count: 1 }),
        "{:?} {:#?}",
        report.detail,
        report.issues
    );
    assert_eq!(report.issues.len(), 1);
    let issue = &report.issues[0];
    assert_eq!(issue.rule, "shadcn/no-restyle");
    assert_eq!(issue.source, IssueSource::ShadcnLint);
    assert_eq!(issue.severity, Severity::Warning);
    assert_eq!(
        issue.node_id,
        Some(NodeId::parse("n_save0001").expect("node id"))
    );
    assert_eq!(
        issue.component_id,
        Some(ComponentId::parse(BUTTON).expect("component id"))
    );
    assert_eq!(issue.message, "Button is restyled with bg-blue-600.");
    assert_eq!(
        issue.root_cause.as_deref(),
        Some("shadcn:shadcn/no-restyle")
    );
    assert!(issue.suggestions.is_empty());
    assert!(report.is_current(PAGE, 5));

    // Runs leave nothing behind.
    let runs = dir.path().join("runs");
    let left = std::fs::read_dir(&runs).map_or(0, |entries| entries.count());
    assert_eq!(left, 0);
}

#[test]
fn a_clean_report_passes() {
    let Some(runtime) = runtime() else {
        eprintln!("skipped: neither bun nor node is on PATH");
        return;
    };
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let dir = tempfile::tempdir().expect("tempdir");
    fake_toolchain(dir.path(), SHADCN_LINT_VERSION, CLEAN);
    let lint = ShadcnLint::new(RunnerConfig::new(runtime, dir.path()));
    let report = lint.run(&ctx, ctx.target(&board), PAGE);
    assert_eq!(report.status, CheckStatus::Passed, "{:?}", report.detail);
    assert!(report.error().is_none());
}

#[test]
fn crashes_and_hangs_are_unavailable() {
    let Some(runtime) = runtime() else {
        eprintln!("skipped: neither bun nor node is on PATH");
        return;
    };
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);

    for (script, reason) in [
        (CRASHING, LINT_RUNNER_FAILED),
        (FATAL, LINT_RUNNER_FAILED),
        (HANGING, LINT_RUNNER_TIMEOUT),
    ] {
        let dir = tempfile::tempdir().expect("tempdir");
        fake_toolchain(dir.path(), SHADCN_LINT_VERSION, script);
        let config =
            RunnerConfig::new(&runtime, dir.path()).with_timeout(Duration::from_millis(1500));
        let report = ShadcnLint::new(config).run(&ctx, ctx.target(&board), PAGE);
        assert_eq!(report.status, unavailable(reason), "{:?}", report.detail);
        assert!(report.issues.is_empty());
        assert_eq!(
            report.error().map(|error| error.code),
            Some(ErrorCode::LintUnavailable)
        );
    }
}

/// Runs the real pinned toolchain, which the repository's `bun install`
/// puts in `crates/lint/toolchain`.
#[test]
fn the_real_shadcn_lint_finds_a_restyle() {
    let Some(runtime) = runtime() else {
        eprintln!("skipped: neither bun nor node is on PATH");
        return;
    };
    let config =
        RunnerConfig::new(runtime, bundled_toolchain()).with_timeout(Duration::from_secs(120));
    if let Err(error) = config.verify() {
        panic!("{error}. Run `bun install` at the repository root first.");
    }
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let source = "<Button data-id=\"n_save0001\" className=\"bg-[#2563eb] rounded-full p-[18px]\">Save</Button>";
    let report = ShadcnLint::new(config).run(&ctx, ctx.target(&board), source);
    assert!(
        matches!(report.status, CheckStatus::Failed(_)),
        "{:?} {:?}",
        report.status,
        report.detail
    );
    assert!(
        report
            .issues
            .iter()
            .all(|issue| issue.source == IssueSource::ShadcnLint
                && issue.rule.starts_with("shadcn/")),
        "{:#?}",
        report.issues
    );
}
