//! The adapter that runs the official `@shadcn/lint` on generated TSX.
//!
//! `@shadcn/lint` is an ESLint (and Oxlint) plugin, not a command. The
//! adapter keeps a pinned toolchain directory (`@shadcn/lint`, ESLint, the
//! TypeScript parser and Tailwind, at the exact versions in
//! [`TOOLCHAIN_PACKAGE_JSON`]) and, for each run, writes a small project
//! inside it: the library's component sources, a theme stylesheet built
//! from the library's tokens, `components.json`, an ESLint config and one
//! page holding the TSX. It runs ESLint on that page with Node or Bun,
//! reads the JSON report, maps each finding's line and column back to the
//! TSX and from there to the node whose `data-id` encloses it, and binds
//! the result to the TSX's hash and the revision it was made for.
//!
//! A runner is trusted only when the runtime exists and the toolchain holds
//! the pinned `@shadcn/lint` and ESLint. Without a trusted runner the check
//! is `unavailable` with reason `lint_runner_missing`. A runner that
//! crashes or times out is `unavailable` too. It is never `passed`.

use crate::index::Modes;
use crate::markup::Markup;
use crate::{LintContext, Target};
use delight_protocol::{
    CheckNotRun, CheckStatus, ErrorCode, Issue, IssueId, IssueSource, IssueStatus, NodeId,
    PreviewConditions, ProtocolError, Revision, Severity, VariableType, VariableValue,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The `@shadcn/lint` version the adapter trusts.
pub const SHADCN_LINT_VERSION: &str = "0.2.5";

/// The toolchain's `package.json`, with the exact pinned versions. The
/// repository's `postinstall` installs it on its own in
/// `crates/lint/toolchain` (never as a workspace, so its TypeScript 6 is not
/// mixed with the workspaces' TypeScript 7), so a plain `bun install` sets up
/// a trusted runner for tests; elsewhere, installing it in any directory does
/// the same.
pub const TOOLCHAIN_PACKAGE_JSON: &str = include_str!("../toolchain/package.json");

/// The toolchain directory inside this repository, installed by the
/// repository's `bun install`.
pub fn bundled_toolchain() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/toolchain"))
}

/// No trusted runner is configured.
pub const LINT_RUNNER_MISSING: &str = "lint_runner_missing";
/// The runner started but did not produce a report.
pub const LINT_RUNNER_FAILED: &str = "lint_runner_failed";
/// The runner took longer than its timeout.
pub const LINT_RUNNER_TIMEOUT: &str = "lint_runner_timeout";

/// Rules the adapter turns on, all from `@shadcn/lint`.
const RULES: &[&str] = &[
    "no-restyle",
    "no-raw-colors",
    "no-arbitrary-values",
    "no-inline-styles",
    "no-unknown-classes",
    "require-static-classes",
];

/// Where to find the runtime and the pinned toolchain.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunnerConfig {
    /// `node` or `bun`.
    pub runtime: PathBuf,
    /// The directory holding `node_modules` for [`TOOLCHAIN_PACKAGE_JSON`].
    pub toolchain: PathBuf,
    pub timeout: Duration,
}

impl RunnerConfig {
    pub fn new(runtime: impl Into<PathBuf>, toolchain: impl Into<PathBuf>) -> Self {
        Self {
            runtime: runtime.into(),
            toolchain: toolchain.into(),
            timeout: Duration::from_secs(60),
        }
    }

    /// The runner named by `DELIGHT_LINT_RUNTIME` and
    /// `DELIGHT_LINT_TOOLCHAIN`. The runtime defaults to `bun`, then `node`,
    /// on `PATH`; the toolchain to `~/.delight/lint-toolchain`. `None` when
    /// no runtime is found.
    pub fn from_env() -> Option<Self> {
        let runtime = match std::env::var_os("DELIGHT_LINT_RUNTIME") {
            Some(path) => PathBuf::from(path),
            None => find_on_path("bun").or_else(|| find_on_path("node"))?,
        };
        let toolchain = match std::env::var_os("DELIGHT_LINT_TOOLCHAIN") {
            Some(path) => PathBuf::from(path),
            None => PathBuf::from(std::env::var_os("HOME")?).join(".delight/lint-toolchain"),
        };
        Some(Self::new(runtime, toolchain))
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// A file inside an installed package, looked up the way Node resolves
    /// packages: in the toolchain's `node_modules`, then its parents'
    /// (a workspace install may hoist packages to the repository root).
    fn module_file(&self, relative: &str) -> Option<PathBuf> {
        self.toolchain
            .ancestors()
            .map(|dir| dir.join("node_modules").join(relative))
            .find(|candidate| candidate.is_file())
    }

    fn eslint(&self) -> Option<PathBuf> {
        self.module_file("eslint/bin/eslint.js")
    }

    /// Checks that this runner can be trusted: the runtime exists and the
    /// toolchain holds the pinned `@shadcn/lint` and ESLint. The error says
    /// what is missing.
    pub fn verify(&self) -> Result<(), String> {
        if !self.runtime.is_file() {
            return Err(format!(
                "the runtime {} was not found",
                self.runtime.display()
            ));
        }
        let manifest = self
            .module_file("@shadcn/lint/package.json")
            .ok_or_else(|| {
                format!(
                    "@shadcn/lint is not installed in {}",
                    self.toolchain.display()
                )
            })?;
        let text = std::fs::read_to_string(&manifest)
            .map_err(|error| format!("@shadcn/lint's package.json could not be read: {error}"))?;
        let version = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|value| value.get("version")?.as_str().map(str::to_owned))
            .unwrap_or_default();
        if version != SHADCN_LINT_VERSION {
            return Err(format!(
                "@shadcn/lint {version} is installed, and Delight trusts {SHADCN_LINT_VERSION}"
            ));
        }
        if self.eslint().is_none() {
            return Err(format!(
                "ESLint is not installed in {}",
                self.toolchain.display()
            ));
        }
        Ok(())
    }
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

/// The SHA-256 of a TSX source, in hex. Reports are bound to it.
pub fn source_hash(tsx: &str) -> String {
    let digest = Sha256::digest(tsx.as_bytes());
    let mut out = String::with_capacity(64);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// One run's result.
#[derive(Clone, Debug, PartialEq)]
pub struct ShadcnReport {
    /// `passed`, `failed` or `unavailable`. Never `passed` without a run.
    pub status: CheckStatus,
    pub issues: Vec<Issue>,
    /// The hash of the TSX that was checked.
    pub source_hash: String,
    /// The revision the TSX belongs to.
    pub revision: Revision,
    /// Why the runner was unavailable, in words, when it was.
    pub detail: Option<String>,
}

impl ShadcnReport {
    fn unavailable(reason: &str, detail: String, tsx: &str, revision: Revision) -> Self {
        Self {
            status: CheckStatus::Unavailable(CheckNotRun {
                reason: reason.to_owned(),
            }),
            issues: Vec::new(),
            source_hash: source_hash(tsx),
            revision,
            detail: Some(detail),
        }
    }

    /// Whether the report still describes this TSX at this revision. A
    /// stale report must be discarded, never shown as current.
    pub fn is_current(&self, tsx: &str, revision: Revision) -> bool {
        self.revision == revision && self.source_hash == source_hash(tsx)
    }

    /// `lint_unavailable` when the check could not run.
    pub fn error(&self) -> Option<ProtocolError> {
        let CheckStatus::Unavailable(CheckNotRun { reason }) = &self.status else {
            return None;
        };
        Some(
            ProtocolError::new(
                ErrorCode::LintUnavailable,
                format!(
                    "The shadcn lint check could not run ({reason}): {}",
                    self.detail.as_deref().unwrap_or("no details")
                ),
            )
            .with_next_action("Install the pinned lint toolchain, then run the check again."),
        )
    }
}

/// Runs `@shadcn/lint`, or reports that it cannot.
#[derive(Clone, Debug, Default)]
pub struct ShadcnLint {
    runner: Option<RunnerConfig>,
}

impl ShadcnLint {
    pub fn new(runner: RunnerConfig) -> Self {
        Self {
            runner: Some(runner),
        }
    }

    /// No runner: every check is `unavailable`.
    pub fn disabled() -> Self {
        Self { runner: None }
    }

    /// The runner from the environment, if any. See
    /// [`RunnerConfig::from_env`].
    pub fn from_env() -> Self {
        Self {
            runner: RunnerConfig::from_env(),
        }
    }

    pub fn runner(&self) -> Option<&RunnerConfig> {
        self.runner.as_ref()
    }

    /// Checks `tsx`, which belongs to `target`'s artboard at its revision.
    pub fn run(&self, ctx: &LintContext<'_>, target: Target<'_>, tsx: &str) -> ShadcnReport {
        let revision = target.artboard.revision;
        let Some(runner) = &self.runner else {
            return ShadcnReport::unavailable(
                LINT_RUNNER_MISSING,
                String::from("no lint runner is configured"),
                tsx,
                revision,
            );
        };
        if let Err(detail) = runner.verify() {
            return ShadcnReport::unavailable(LINT_RUNNER_MISSING, detail, tsx, revision);
        }
        let output = match execute(runner, ctx, target, tsx) {
            Ok(output) => output,
            Err((reason, detail)) => {
                return ShadcnReport::unavailable(reason, detail, tsx, revision);
            }
        };
        match read_report(&output.stdout) {
            Ok(diagnostics) => {
                let markup = crate::markup::parse(tsx).ok();
                let issues: Vec<Issue> = diagnostics
                    .into_iter()
                    .filter_map(|diagnostic| {
                        to_issue(
                            ctx,
                            target,
                            markup.as_ref(),
                            output.prefix_lines,
                            diagnostic,
                        )
                    })
                    .collect();
                let status = crate::status::check_status(&issues);
                ShadcnReport {
                    status,
                    issues,
                    source_hash: source_hash(tsx),
                    revision,
                    detail: None,
                }
            }
            Err(detail) => ShadcnReport::unavailable(LINT_RUNNER_FAILED, detail, tsx, revision),
        }
    }
}

/// One ESLint message.
#[derive(Clone, Debug, PartialEq)]
pub struct Diagnostic {
    /// The rule, such as `shadcn/no-restyle`.
    pub rule: String,
    /// ESLint severity: 2 for errors, 1 for warnings.
    pub severity: u8,
    pub message: String,
    pub line: u32,
    pub column: u32,
}

/// Reads ESLint's JSON report: an array of files, each with `messages`.
/// Anything printed before the report is skipped. A fatal parse message
/// means the page could not be read, which is a runner failure.
pub fn read_report(stdout: &str) -> Result<Vec<Diagnostic>, String> {
    let start = stdout
        .find('[')
        .ok_or_else(|| String::from("the runner printed no report"))?;
    let value: Value = serde_json::from_str(stdout[start..].trim())
        .map_err(|error| format!("the runner's report could not be read: {error}"))?;
    let files = value
        .as_array()
        .ok_or_else(|| String::from("the runner's report is not a list of files"))?;
    let mut out = Vec::new();
    for file in files {
        let Some(messages) = file.get("messages").and_then(Value::as_array) else {
            continue;
        };
        for message in messages {
            let text = message
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            if message.get("fatal").and_then(Value::as_bool) == Some(true) {
                return Err(format!("the generated page could not be parsed: {text}"));
            }
            let Some(rule) = message.get("ruleId").and_then(Value::as_str) else {
                continue;
            };
            let number = |key: &str| {
                message
                    .get(key)
                    .and_then(Value::as_u64)
                    .and_then(|n| u32::try_from(n).ok())
                    .unwrap_or(0)
            };
            out.push(Diagnostic {
                rule: rule.to_owned(),
                severity: u8::try_from(
                    message.get("severity").and_then(Value::as_u64).unwrap_or(2),
                )
                .unwrap_or(2),
                message: text,
                line: number("line"),
                column: number("column"),
            });
        }
    }
    Ok(out)
}

fn to_issue(
    ctx: &LintContext<'_>,
    target: Target<'_>,
    markup: Option<&Markup>,
    prefix_lines: u32,
    diagnostic: Diagnostic,
) -> Option<Issue> {
    let fallback = if diagnostic.severity >= 2 {
        Severity::Warning
    } else {
        Severity::Suggestion
    };
    let severity = ctx.policy.severity_or(&diagnostic.rule, fallback)?;
    let line = diagnostic
        .line
        .checked_sub(prefix_lines)
        .filter(|line| *line > 0);
    let element = line.zip(markup).and_then(|(line, markup)| {
        let offset = markup.offset_of(line, diagnostic.column.max(1))?;
        markup.node_at(offset)
    });
    let node_id = element
        .and_then(|element| element.data_id())
        .and_then(|id| NodeId::parse(id).ok());
    let message = match (&node_id, line) {
        (None, Some(line)) => format!(
            "Line {line}, column {}: {}",
            diagnostic.column, diagnostic.message
        ),
        _ => diagnostic.message,
    };
    let component_id = element
        .filter(|element| element.is_component())
        .and_then(|element| ctx.index.component_named(&element.name))
        .map(|component| component.id.clone());
    Some(Issue {
        id: IssueId::generate(),
        project_id: ctx.project_id.clone(),
        source: IssueSource::ShadcnLint,
        root_cause: Some(format!("shadcn:{}", diagnostic.rule)),
        rule: diagnostic.rule,
        severity,
        status: IssueStatus::Open,
        message,
        page_id: Some(target.artboard.page_id.clone()),
        artboard_id: Some(target.artboard.id.clone()),
        node_id,
        component_id,
        revision: target.artboard.revision,
        change_author: target.change_author.cloned(),
        reported_by: ctx.reporter.clone(),
        conditions: (!target.artboard.modes.is_empty()).then(|| PreviewConditions {
            width: None,
            modes: target.artboard.modes.clone(),
            state: None,
        }),
        suggestions: Vec::new(),
        created_at: ctx.now.clone(),
    })
}

struct Output {
    stdout: String,
    /// Lines of the page before the TSX starts.
    prefix_lines: u32,
}

type RunError = (&'static str, String);

/// Writes the project, runs ESLint and returns its output.
fn execute(
    runner: &RunnerConfig,
    ctx: &LintContext<'_>,
    target: Target<'_>,
    tsx: &str,
) -> Result<Output, RunError> {
    let failed =
        |what: &str, error: std::io::Error| (LINT_RUNNER_FAILED, format!("{what}: {error}"));
    let eslint = runner.eslint().ok_or_else(|| {
        (
            LINT_RUNNER_FAILED,
            String::from("ESLint is no longer installed in the toolchain"),
        )
    })?;
    let runs = runner.toolchain.join("runs");
    std::fs::create_dir_all(&runs).map_err(|e| failed("could not prepare the run directory", e))?;
    let dir = tempfile::Builder::new()
        .prefix("run-")
        .tempdir_in(&runs)
        .map_err(|e| failed("could not prepare the run directory", e))?;
    let prefix_lines = write_project(dir.path(), ctx, &target.artboard.modes, tsx)
        .map_err(|e| failed("could not write the lint project", e))?;

    let mut child = Command::new(&runner.runtime)
        .arg(eslint)
        .args([
            "--format",
            "json",
            "--no-warn-ignored",
            "--config",
            "eslint.config.mjs",
            "src/page.tsx",
        ])
        .current_dir(dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| failed("the runner could not start", e))?;
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() >= runner.timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err((
                    LINT_RUNNER_TIMEOUT,
                    format!(
                        "the runner took longer than {} seconds",
                        runner.timeout.as_secs()
                    ),
                ));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(error) => return Err(failed("the runner could not be waited on", error)),
        }
    };
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    // ESLint exits 0 with no errors and 1 with lint errors. Anything else
    // is a crash or a configuration problem.
    if !matches!(status.code(), Some(0 | 1)) {
        let lines: Vec<&str> = stderr.lines().collect();
        let tail = lines[lines.len().saturating_sub(5)..].join(" ");
        return Err((
            LINT_RUNNER_FAILED,
            format!("the runner exited with {status}: {tail}"),
        ));
    }
    Ok(Output {
        stdout,
        prefix_lines,
    })
}

fn drain<R: Read + Send + 'static>(reader: Option<R>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut reader) = reader {
            let _ = reader.read_to_string(&mut text);
        }
        text
    })
}

/// `DropdownMenu` → `dropdown-menu`.
fn file_name(component: &str) -> String {
    let mut out = String::new();
    for (index, c) in component.chars().enumerate() {
        if c.is_ascii_uppercase() {
            if index > 0 && !out.ends_with('-') {
                out.push('-');
            }
            out.push(c.to_ascii_lowercase());
        } else if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_owned()
}

/// Writes the lint project into `dir` and returns how many lines of
/// `src/page.tsx` come before the TSX.
fn write_project(
    dir: &Path,
    ctx: &LintContext<'_>,
    modes: &Modes,
    tsx: &str,
) -> std::io::Result<u32> {
    let src = dir.join("src");
    let ui = src.join("components/ui");
    std::fs::create_dir_all(&ui)?;
    std::fs::create_dir_all(src.join("lib"))?;
    std::fs::write(
        dir.join("package.json"),
        "{\"private\":true,\"type\":\"module\"}\n",
    )?;
    std::fs::write(dir.join("components.json"), COMPONENTS_JSON)?;
    std::fs::write(dir.join("tsconfig.json"), TSCONFIG_JSON)?;
    std::fs::write(dir.join("eslint.config.mjs"), eslint_config())?;
    std::fs::write(src.join("lib/utils.ts"), UTILS_TS)?;
    std::fs::write(src.join("app.css"), theme_css(ctx, modes))?;

    let markup = crate::markup::parse(tsx).ok();
    let used: std::collections::BTreeSet<&str> = markup
        .as_ref()
        .map(|markup| {
            markup
                .elements()
                .into_iter()
                .filter(|element| element.is_component())
                .map(|element| element.name.as_str())
                .collect()
        })
        .unwrap_or_default();
    let mut page = String::new();
    for component in ctx.index.components() {
        let file = file_name(&component.name);
        if file.is_empty() {
            continue;
        }
        std::fs::write(ui.join(format!("{file}.tsx")), &component.tsx)?;
        if used.contains(component.name.as_str()) {
            let _ = writeln!(
                page,
                "import {{ {} }} from \"@/components/ui/{file}\"",
                component.name
            );
        }
    }
    page.push_str("\nexport default function DelightArtboard() {\n  return (\n    <>\n");
    let prefix_lines = u32::try_from(page.matches('\n').count()).unwrap_or(u32::MAX);
    page.push_str(tsx);
    page.push_str("\n    </>\n  )\n}\n");
    std::fs::write(src.join("page.tsx"), page)?;
    Ok(prefix_lines)
}

const COMPONENTS_JSON: &str = r#"{
  "$schema": "https://ui.shadcn.com/schema.json",
  "style": "new-york",
  "rsc": false,
  "tsx": true,
  "tailwind": {
    "config": "",
    "css": "src/app.css",
    "baseColor": "neutral",
    "cssVariables": true
  },
  "aliases": {
    "components": "@/components",
    "utils": "@/lib/utils",
    "ui": "@/components/ui",
    "lib": "@/lib"
  }
}
"#;

const TSCONFIG_JSON: &str = r#"{
  "compilerOptions": {
    "jsx": "react-jsx",
    "baseUrl": ".",
    "paths": { "@/*": ["./src/*"] }
  },
  "include": ["src"]
}
"#;

const UTILS_TS: &str = "export function cn(...inputs: Array<string | false | null | undefined>) {\n  return inputs.filter(Boolean).join(\" \")\n}\n";

fn eslint_config() -> String {
    let mut rules = String::new();
    for rule in RULES {
        let setting = if *rule == "no-restyle" {
            "[\"error\", { allow: [\"layout\"] }]"
        } else {
            "\"error\""
        };
        let _ = writeln!(rules, "      \"shadcn/{rule}\": {setting},");
    }
    format!(
        r#"import {{ plugin as shadcn }} from "@shadcn/lint"
import tsParser from "@typescript-eslint/parser"

export default [
  {{
    files: ["**/*.tsx", "**/*.ts"],
    languageOptions: {{
      parser: tsParser,
      parserOptions: {{ ecmaFeatures: {{ jsx: true }} }},
    }},
    plugins: {{ shadcn }},
    rules: {{
{rules}    }},
  }},
  {{
    files: ["src/components/ui/**"],
    rules: {{ "shadcn/no-restyle": "off" }},
  }},
]
"#
    )
}

/// The theme: every color and dimension token under the artboard's modes,
/// and `@theme inline` entries so `bg-primary` and friends exist.
fn theme_css(ctx: &LintContext<'_>, modes: &Modes) -> String {
    let mut root = String::new();
    let mut theme = String::new();
    for variable in &ctx.library().variables {
        let value = match ctx.index.resolve(&variable.id, modes) {
            Some(VariableValue::Color(color)) => color.value.clone(),
            Some(VariableValue::Dimension(number)) => {
                let unit = match number.unit {
                    delight_protocol::Unit::Rem => "rem",
                    delight_protocol::Unit::Em => "em",
                    delight_protocol::Unit::Percent => "%",
                    _ => "px",
                };
                format!("{}{unit}", crate::rules::short_number(number.value))
            }
            _ => continue,
        };
        let name = variable.css_name.trim_start_matches("--");
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            continue;
        }
        let _ = writeln!(root, "  --{name}: {value};");
        if variable.value_type == VariableType::Color && !name.starts_with("color-") {
            let _ = writeln!(theme, "  --color-{name}: var(--{name});");
        }
    }
    format!("@import \"tailwindcss\";\n\n:root {{\n{root}}}\n\n@theme inline {{\n{theme}}}\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_component_files() {
        assert_eq!(file_name("Button"), "button");
        assert_eq!(file_name("DropdownMenu"), "dropdown-menu");
        assert_eq!(file_name("Radio Group"), "radio-group");
    }

    #[test]
    fn hashes_sources() {
        assert_eq!(source_hash("a").len(), 64);
        assert_ne!(source_hash("a"), source_hash("b"));
    }

    #[test]
    fn reads_eslint_reports() {
        let report = r#"warning: something first
[{"filePath":"/x/src/page.tsx","messages":[
  {"ruleId":"shadcn/no-raw-colors","severity":2,"message":"\"bg-blue-600\" is a raw color.","line":8,"column":9},
  {"ruleId":null,"severity":1,"message":"unused directive","line":1,"column":1}
]}]"#;
        let diagnostics = read_report(report).expect("report");
        assert_eq!(diagnostics.len(), 1);
        assert_eq!(diagnostics[0].rule, "shadcn/no-raw-colors");
        assert_eq!((diagnostics[0].line, diagnostics[0].column), (8, 9));
        let fatal = r#"[{"messages":[{"fatal":true,"severity":2,"message":"Parsing error","line":3,"column":1}]}]"#;
        assert!(read_report(fatal).is_err());
        assert!(read_report("Oops").is_err());
    }

    #[test]
    fn checks_the_toolchain() {
        let dir = tempfile::tempdir().expect("temp dir");
        let runtime = dir.path().join("node");
        std::fs::write(&runtime, "").expect("runtime");
        let config = RunnerConfig::new(&runtime, dir.path().join("toolchain"));
        assert!(config.verify().is_err());
        let package = dir.path().join("toolchain/node_modules/@shadcn/lint");
        std::fs::create_dir_all(&package).expect("dirs");
        std::fs::write(package.join("package.json"), "{\"version\":\"0.1.0\"}").expect("write");
        assert!(config.verify().expect_err("old version").contains("0.1.0"));
        std::fs::write(
            package.join("package.json"),
            format!("{{\"version\":\"{SHADCN_LINT_VERSION}\"}}"),
        )
        .expect("write");
        assert!(config.verify().expect_err("no eslint").contains("ESLint"));
        let eslint = dir.path().join("toolchain/node_modules/eslint/bin");
        std::fs::create_dir_all(&eslint).expect("dirs");
        std::fs::write(eslint.join("eslint.js"), "").expect("write");
        assert!(config.verify().is_ok());
        let pinned: Value = serde_json::from_str(TOOLCHAIN_PACKAGE_JSON).expect("json");
        assert_eq!(
            pinned["devDependencies"]["@shadcn/lint"].as_str(),
            Some(SHADCN_LINT_VERSION)
        );
    }
}
