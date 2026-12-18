//! Writes `summary.md` and `summary.json` for a run folder from what the
//! run left there: `trace.json`, `dataset.json`, `integrity-*.json`,
//! `store-*.json`, the 5 s process samples in `samples.csv` and the
//! machine and server facts in `run-info.txt` (both from `run.sh`).
//!
//! A run shorter than the profile's full length is a short check. Its
//! summary says so at the top and words every target as met or missed "in
//! the short check": it is not a performance gate.

use super::{
    dataset::{read_json, write_json},
    profile::Profile,
    writer::WRITE_TIMEOUT,
};
use crate::{Result, SimError};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fmt::Write as _, path::Path};

/// One process sample from `samples.csv`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    pub epoch_ms: u64,
    pub rss_bytes: u64,
    pub cpu_pct: f64,
}

pub fn parse_samples(text: &str) -> Vec<Sample> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split(',').map(str::trim);
            Some(Sample {
                epoch_ms: fields.next()?.parse().ok()?,
                rss_bytes: fields.next()?.parse().ok()?,
                cpu_pct: fields.next().and_then(|f| f.parse().ok()).unwrap_or(0.0),
            })
        })
        .collect()
}

pub fn parse_info(text: &str) -> BTreeMap<String, String> {
    text.lines()
        .filter_map(|line| line.split_once('='))
        .map(|(key, value)| (key.trim().to_string(), value.trim().to_string()))
        .collect()
}

/// How a target came out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Met,
    Missed,
    NotMeasured,
}

impl Verdict {
    fn of(met: bool) -> Self {
        if met { Self::Met } else { Self::Missed }
    }

    pub fn words(self, short: bool) -> &'static str {
        match (self, short) {
            (Self::Met, true) => "met in the short check",
            (Self::Missed, true) => "missed in the short check",
            (Self::Met, false) => "met",
            (Self::Missed, false) => "missed",
            (Self::NotMeasured, _) => "not measured",
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Met => "met",
            Self::Missed => "missed",
            Self::NotMeasured => "notMeasured",
        }
    }
}

pub struct Row {
    pub target: String,
    pub result: String,
    pub verdict: Verdict,
}

fn mib(bytes: f64) -> f64 {
    bytes / 1024.0 / 1024.0
}

fn ms(value: &Value) -> String {
    value
        .as_f64()
        .map_or_else(|| "n/a".into(), |v| format!("{v:.1} ms"))
}

fn info<'a>(map: &'a BTreeMap<String, String>, key: &str) -> &'a str {
    map.get(key)
        .map(String::as_str)
        .filter(|v| !v.is_empty())
        .unwrap_or("unknown")
}

/// Memory and CPU over a time range, from the process samples.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Usage {
    pub samples: usize,
    pub max_rss: f64,
    pub last_rss: f64,
    /// Mean RSS over the first and the last fifth of the range.
    pub early_rss: f64,
    pub late_rss: f64,
    /// CPU over the intervals wholly inside the range: a sample's CPU
    /// covers the time since the sample before it, so the first sample in
    /// the range is left out when that interval starts before the range.
    pub cpu_samples: usize,
    pub mean_cpu: f64,
    pub max_cpu: f64,
}

pub fn usage(samples: &[Sample], from_ms: u64, to_ms: u64) -> Usage {
    let inside: Vec<&Sample> = samples
        .iter()
        .filter(|s| s.epoch_ms >= from_ms && s.epoch_ms <= to_ms)
        .collect();
    if inside.is_empty() {
        return Usage::default();
    }
    let cpu: Vec<f64> = samples
        .windows(2)
        .filter(|pair| pair[0].epoch_ms >= from_ms && pair[1].epoch_ms <= to_ms)
        .map(|pair| pair[1].cpu_pct)
        .collect();
    let fifth = (inside.len() / 5).max(1);
    let mean = |part: &[&Sample]| {
        part.iter().map(|s| s.rss_bytes as f64).sum::<f64>() / part.len().max(1) as f64
    };
    Usage {
        samples: inside.len(),
        max_rss: inside
            .iter()
            .map(|s| s.rss_bytes as f64)
            .fold(0.0, f64::max),
        last_rss: inside.last().map_or(0.0, |s| s.rss_bytes as f64),
        early_rss: mean(&inside[..fifth]),
        late_rss: mean(&inside[inside.len() - fifth..]),
        cpu_samples: cpu.len(),
        mean_cpu: cpu.iter().sum::<f64>() / cpu.len().max(1) as f64,
        max_cpu: cpu.iter().copied().fold(0.0, f64::max),
    }
}

/// Quiet-window CPU at or under this average counts as no periodic work.
pub const QUIET_CPU_PCT: f64 = 2.0;
/// RSS may grow this much between the first and last fifth of the measured
/// window and still count as no growth.
pub const GROWTH_ALLOWED: f64 = 0.05;

/// How far seeding got, from `seed-progress.csv`: each line is `unix_ms,
/// project index, layers seeded in that project so far`. Only whole lines of
/// three numbers count, since the server can stop partway through one.
/// Null when no line was recorded, so a missing file isn't read as zero.
pub fn seed_progress(text: &str, nodes_per_project: usize) -> Value {
    let mut layers: BTreeMap<u64, u64> = BTreeMap::new();
    let mut recorded = false;
    for line in text.split_inclusive('\n') {
        let Some(line) = line.strip_suffix('\n') else {
            continue;
        };
        let fields: Vec<&str> = line.trim().split(',').map(str::trim).collect();
        let [time, project, done] = fields.as_slice() else {
            continue;
        };
        if let (Ok(_), Ok(project), Ok(done)) = (
            time.parse::<u64>(),
            project.parse::<u64>(),
            done.parse::<u64>(),
        ) {
            recorded = true;
            let entry = layers.entry(project).or_default();
            *entry = (*entry).max(done);
        }
    }
    if !recorded {
        return Value::Null;
    }
    json!({
        "layers": layers.values().sum::<u64>(),
        "projectsStarted": layers.len(),
        "projectsComplete": layers.values().filter(|&&n| n >= nodes_per_project as u64).count(),
    })
}

fn integrity_files(dir: &Path) -> Vec<Value> {
    let mut found: Vec<(String, Value)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("integrity-") && name.ends_with(".json") {
                read_json::<Value>(&entry.path()).ok().map(|v| (name, v))
            } else {
                None
            }
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found.into_iter().map(|(_, v)| v).collect()
}

/// Writes `summary.md` and `summary.json`; returns the Markdown.
pub fn write(dir: &Path, profile: &Profile) -> Result<String> {
    // Without dataset.json, seeding never finished; say how far it got.
    let dataset: Value = read_json(&dir.join("dataset.json")).unwrap_or_else(|_| {
        json!({
            "progress": seed_progress(
                &std::fs::read_to_string(dir.join("seed-progress.csv")).unwrap_or_default(),
                profile.nodes_per_project,
            )
        })
    });
    let run_info = std::fs::read_to_string(dir.join("run-info.txt")).unwrap_or_default();
    let run_info = parse_info(&run_info);
    // A trace cut short by the server stopping leaves no trace.json; the
    // summary still reports that run, since the stop is the finding.
    let trace: Value = match read_json(&dir.join("trace.json")) {
        Ok(trace) => trace,
        Err(_) if run_info.contains_key("server_died") => Value::Null,
        Err(err) => return Err(err),
    };
    let samples =
        parse_samples(&std::fs::read_to_string(dir.join("samples.csv")).unwrap_or_default());
    let integrity = integrity_files(dir);
    let stores: Vec<(String, Value)> = ["after-run", "after-restart"]
        .iter()
        .filter_map(|label| {
            read_json::<Value>(&dir.join(format!("store-{label}.json")))
                .ok()
                .map(|v| (label.to_string(), v))
        })
        .collect();
    let markdown = render(
        profile, &trace, &dataset, &run_info, &samples, &integrity, &stores,
    );
    std::fs::write(dir.join("summary.md"), &markdown.0)
        .map_err(|err| SimError(format!("Couldn't write summary.md: {err}")))?;
    write_json(&dir.join("summary.json"), &markdown.1)?;
    Ok(markdown.0)
}

#[allow(clippy::too_many_lines)]
pub fn render(
    profile: &Profile,
    trace: &Value,
    dataset: &Value,
    run_info: &BTreeMap<String, String>,
    samples: &[Sample],
    integrity: &[Value],
    stores: &[(String, Value)],
) -> (String, Value) {
    let asked = |key: &str| run_info.get(key).and_then(|v| v.parse::<f64>().ok());
    let warmup = trace["run"]["warmupMinutes"]
        .as_f64()
        .or_else(|| asked("warmup_minutes"))
        .unwrap_or(profile.full_warmup_minutes);
    let minutes = trace["run"]["minutes"]
        .as_f64()
        .or_else(|| asked("minutes"))
        .unwrap_or(profile.full_minutes);
    let short = trace["shortCheck"]
        .as_bool()
        .unwrap_or(warmup < profile.full_warmup_minutes || minutes < profile.full_minutes);
    let died = run_info.get("server_died").filter(|v| !v.is_empty());
    let exit_code = run_info.get("server_exit_code").filter(|v| !v.is_empty());
    let targets = &profile.targets;
    let mut md = String::new();
    let mut rows: Vec<Row> = Vec::new();

    // Time ranges, from run.sh's clock (epoch ms).
    let trace_start = run_info
        .get("trace_start_ms")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let trace_end = run_info
        .get("trace_end_ms")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(u64::MAX);
    // The driver records the measured window itself; older traces fall back
    // to counting the measured minutes back from the trace's end.
    let (measured_from, measured_to) = match (
        trace["measureStartUnixMs"].as_u64(),
        trace["measureEndUnixMs"].as_u64(),
    ) {
        (Some(from), Some(to)) => (from, to),
        _ => (
            trace_end
                .saturating_sub((minutes * 60_000.0) as u64)
                .max(trace_start),
            trace_end,
        ),
    };
    // Without trace.json the workload never ran, so nothing was measured
    // under load; the samples there come from seeding.
    let measured = if trace.is_null() {
        Usage::default()
    } else {
        usage(samples, measured_from, measured_to)
    };
    // Without dataset.json or trace.json the server stopped while seeding;
    // without trace.json alone it stopped during the trace, which then saved
    // nothing.
    let seeding_only = !dataset["projects"].is_array() && trace.is_null();
    let before_stop = if seeding_only {
        "while seeding"
    } else {
        "before the server stopped"
    };
    // What the server used while the trace ran at all, seeding included:
    // all there is to report when the trace saved nothing.
    let seeding = if trace.is_null() {
        usage(samples, trace_start, trace_end)
    } else {
        Usage::default()
    };
    let not_run = || {
        let why = if seeding_only {
            "the workload never ran"
        } else {
            "the trace saved no results"
        };
        if seeding.samples == 0 {
            format!("not measured: {why}")
        } else {
            format!(
                "not measured: {why}; peak {:.1} MiB {before_stop}",
                mib(seeding.max_rss)
            )
        }
    };
    let quiet = usage(
        samples,
        run_info
            .get("quiet_start_ms")
            .and_then(|v| v.parse().ok())
            .unwrap_or(u64::MAX),
        run_info
            .get("quiet_end_ms")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0),
    );

    // Targets.
    let p95 = trace["writes"]["p95"].as_f64().unwrap_or(f64::NAN);
    let writes = trace["writes"]["count"].as_u64().unwrap_or(0);
    rows.push(Row {
        target: format!(
            "Write acknowledgement p95 under {} ms",
            targets.write_p95_ms
        ),
        result: if trace.is_null() && seeding_only {
            "no writes ran: the server stopped first".into()
        } else if trace.is_null() {
            "not measured: the trace saved no results".into()
        } else {
            format!("{p95:.1} ms over {writes} writes")
        },
        verdict: if writes == 0 {
            Verdict::NotMeasured
        } else {
            Verdict::of(p95 < targets.write_p95_ms)
        },
    });
    for phase in trace["phases"].as_array().into_iter().flatten() {
        let p95 = phase["writes"]["p95"].as_f64().unwrap_or(f64::NAN);
        let count = phase["writes"]["count"].as_u64().unwrap_or(0);
        rows.push(Row {
            target: format!(
                "Write p95 under {} ms, phase \"{}\"",
                targets.write_p95_ms,
                phase["name"].as_str().unwrap_or_default()
            ),
            result: format!("{p95:.1} ms over {count} writes"),
            verdict: if count == 0 {
                Verdict::NotMeasured
            } else {
                Verdict::of(p95 < targets.write_p95_ms)
            },
        });
    }
    if let Some(limit) = targets.rss_mib {
        rows.push(Row {
            target: format!("RSS under {limit} MiB, steady"),
            result: if trace.is_null() {
                not_run()
            } else if measured.samples == 0 {
                "no process samples".into()
            } else {
                format!(
                    "peak {:.1} MiB, last {:.1} MiB",
                    mib(measured.max_rss),
                    mib(measured.last_rss)
                )
            },
            verdict: if measured.samples == 0 {
                Verdict::NotMeasured
            } else {
                Verdict::of(mib(measured.max_rss) < limit)
            },
        });
    }
    let growth = if measured.early_rss > 0.0 {
        measured.late_rss / measured.early_rss - 1.0
    } else {
        f64::NAN
    };
    rows.push(Row {
        target: format!(
            "No memory growth (under {:.0}% from the first to the last fifth)",
            GROWTH_ALLOWED * 100.0
        ),
        result: if trace.is_null() {
            not_run()
        } else if growth.is_nan() {
            "no process samples".into()
        } else {
            format!(
                "{:.1} MiB to {:.1} MiB ({:+.1}%)",
                mib(measured.early_rss),
                mib(measured.late_rss),
                growth * 100.0
            )
        },
        verdict: if growth.is_nan() {
            Verdict::NotMeasured
        } else {
            Verdict::of(growth < GROWTH_ALLOWED)
        },
    });
    let oom = info(run_info, "oom_killed");
    let swap_before = info(run_info, "swap_used_before");
    let swap_after = info(run_info, "swap_used_after");
    let swap_grew = run_info.get("swap_grew").map(String::as_str);
    let mut result = format!("OOM killed: {oom}");
    if let Some(when) = died {
        let _ = write!(result, "; the server stopped {when}");
        if let Some(code) = exit_code {
            let _ = write!(result, " with exit code {code}");
        }
    }
    let _ = write!(
        result,
        "; swap used before {swap_before}, after {swap_after}"
    );
    rows.push(Row {
        target: "No out-of-memory kill and no swapping".into(),
        result,
        verdict: if oom == "true" || swap_grew == Some("true") || died.is_some() {
            Verdict::Missed
        } else if oom == "false" && swap_grew == Some("false") {
            Verdict::Met
        } else {
            Verdict::NotMeasured
        },
    });
    let bursts: Vec<&Value> = trace["server"]["bursts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|b| b["measured"].as_bool().unwrap_or(false))
        .collect();
    let undrained = bursts.iter().filter(|b| b["drainedMs"].is_null()).count();
    let slowest = bursts
        .iter()
        .filter_map(|b| b["drainedMs"].as_f64())
        .fold(0.0, f64::max);
    let deepest = bursts
        .iter()
        .filter_map(|b| b["maxDepth"].as_u64())
        .max()
        .unwrap_or(0);
    rows.push(Row {
        target: format!(
            "Write queue drains after each burst (within {} s)",
            targets.queue_drain_secs
        ),
        result: if bursts.is_empty() {
            trace["server"]["error"]
                .as_str()
                .map_or_else(|| "no measured bursts".into(), |e| format!("unavailable: {e}"))
        } else if undrained == bursts.len() {
            format!(
                "{} bursts, deepest queue {deepest}, none drained within {} s",
                bursts.len(),
                targets.queue_drain_secs
            )
        } else {
            format!(
                "{} bursts, deepest queue {deepest}, slowest drain {:.0} ms, {undrained} not drained",
                bursts.len(),
                slowest
            )
        },
        verdict: if bursts.is_empty() {
            Verdict::NotMeasured
        } else {
            Verdict::of(undrained == 0 && slowest <= targets.queue_drain_secs * 1000.0)
        },
    });
    rows.push(Row {
        target: format!("Quiet server does no periodic scans (CPU at or under {QUIET_CPU_PCT}%)"),
        result: if quiet.cpu_samples == 0 {
            "no quiet-window samples".into()
        } else {
            format!(
                "mean {:.2}%, max {:.2}% over {} samples after the trace",
                quiet.mean_cpu, quiet.max_cpu, quiet.cpu_samples
            )
        },
        verdict: if quiet.cpu_samples == 0 {
            Verdict::NotMeasured
        } else {
            Verdict::of(quiet.mean_cpu <= QUIET_CPU_PCT)
        },
    });
    if let Some(limit) = targets.commit_to_paint_p95_ms {
        rows.push(Row {
            target: format!("Commit-to-paint p95 under {limit} ms"),
            result: format!(
                "not measured here (needs the editor's frame timing); end to end p95 {}",
                ms(&trace["live"]["endToEnd"]["p95"])
            ),
            verdict: Verdict::NotMeasured,
        });
    }

    // Header.
    let date = run_info
        .get("date")
        .cloned()
        .or_else(|| trace["startedUnix"].as_u64().map(|t| t.to_string()))
        .unwrap_or_else(|| "date not recorded".to_string());
    let _ = writeln!(md, "# Load check: {}, {date}\n", profile.name);
    if short {
        let _ = writeln!(
            md,
            "**SHORT CHECK: not a performance gate.** {warmup} min warmup and {minutes} min measured, \
             against the full run's {} min warmup and {} min. Every target below is reported as met \
             or missed in the short check only.\n",
            profile.full_warmup_minutes, profile.full_minutes
        );
    }
    if let Some(when) = died {
        let _ = writeln!(
            md,
            "**The server stopped {when}** (OOM killed: {oom}{}). Measurements stop where it \
             stopped, and checks that needed a running server didn't run.\n",
            exit_code.map_or_else(String::new, |code| format!(", exit code {code}"))
        );
        let last: Vec<String> = samples
            .iter()
            .rev()
            .take(3)
            .rev()
            .map(|s| {
                format!(
                    "{:.1} MiB at {:.0}% CPU",
                    mib(s.rss_bytes as f64),
                    s.cpu_pct
                )
            })
            .collect();
        if !last.is_empty() {
            let _ = writeln!(md, "Last process samples: {}.\n", last.join(", "));
        }
    }
    let integrity_passed = !integrity.is_empty()
        && integrity
            .iter()
            .all(|r| r["passed"].as_bool().unwrap_or(false));
    let _ = writeln!(
        md,
        "Integrity: **{}**{}. Write acknowledgement p50 {}, p95 {}, p99 {}. Peak RSS {}.\n",
        if integrity_passed {
            "passed".to_string()
        } else if integrity.is_empty() {
            died.map_or_else(
                || "not run".to_string(),
                |when| format!("not run: the server was killed {when}"),
            )
        } else {
            "FAILED".to_string()
        },
        if integrity.is_empty() {
            String::new()
        } else {
            format!(
                " ({})",
                integrity
                    .iter()
                    .map(|r| format!(
                        "{}: {} lost writes, {} silent conflicts",
                        r["label"].as_str().unwrap_or_default(),
                        r["lostWrites"],
                        r["silentConflicts"]
                    ))
                    .collect::<Vec<_>>()
                    .join("; ")
            )
        },
        ms(&trace["writes"]["p50"]),
        ms(&trace["writes"]["p95"]),
        ms(&trace["writes"]["p99"]),
        if measured.samples > 0 {
            format!("{:.1} MiB", mib(measured.max_rss))
        } else if seeding.samples > 0 {
            format!("{:.1} MiB {before_stop}", mib(seeding.max_rss))
        } else {
            "not sampled".to_string()
        }
    );

    let _ = writeln!(md, "## Setup\n");
    let _ = writeln!(
        md,
        "- **Hardware:** {}, {} memory, disk {}, {}",
        info(run_info, "chip"),
        info(run_info, "memory"),
        info(run_info, "disk"),
        info(run_info, "os")
    );
    let _ = writeln!(
        md,
        "- **Server:** {} ({})",
        info(run_info, "mode"),
        info(run_info, "limits")
    );
    let projects = dataset["projects"].as_array().map_or(0, Vec::len);
    let nodes: u64 = dataset["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["nodes"].as_u64())
        .sum();
    let instances: u64 = dataset["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["instances"].as_u64())
        .sum();
    if dataset["projects"].is_array() {
        let _ = writeln!(
            md,
            "- **Dataset:** {projects} projects, {} layers each ({nodes} in all), {instances} \
             linked Button instances expanded from the starter definition, seeded through MCP in \
             {:.1} s",
            dataset["nodesPerProject"],
            dataset["seconds"].as_f64().unwrap_or(0.0)
        );
    } else if !seeding_only {
        let _ = writeln!(
            md,
            "- **Dataset:** `dataset.json` couldn't be read, so the seeded dataset isn't reported."
        );
    } else {
        let progress = &dataset["progress"];
        let wanted = profile.projects();
        let ran_for = run_info
            .get("trace_end_ms")
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&end| trace_start > 0 && end >= trace_start)
            .map_or_else(String::new, |end| {
                format!(
                    ", {:.0} s after the trace started",
                    (end - trace_start) as f64 / 1000.0
                )
            });
        let got = if progress.is_null() {
            "No seeding progress was recorded, so how far it got isn't known.".to_string()
        } else {
            format!(
                "By the last progress recorded in `seed-progress.csv`, {} layers were seeded on \
                 {} of the {wanted} projects, and {} projects were complete.",
                progress["layers"].as_u64().unwrap_or(0),
                progress["projectsStarted"].as_u64().unwrap_or(0),
                progress["projectsComplete"].as_u64().unwrap_or(0)
            )
        };
        let _ = writeln!(
            md,
            "- **Dataset:** seeding {wanted} projects of {} layers each ({} in all) through MCP \
             didn't finish{ran_for}. {got}",
            profile.nodes_per_project,
            wanted * profile.nodes_per_project,
        );
    }
    let _ = writeln!(
        md,
        "- **Configuration:** profile `{}`, {}; each writes every {} s, reads context every \
         {} s and saves a checkpoint every {} s, staggered, plus a synchronized write every {} s; \
         mix 70% text and property edits, 20% subtree inserts and replacements of 10 to 50 layers, \
         10% moves, duplicates and deletes; write timeout {} ms",
        profile.name,
        trace["clients"].as_u64().map_or_else(
            || {
                format!(
                    "{} clients planned{}",
                    profile.planned_clients(),
                    if seeding_only { ", none started" } else { "" }
                )
            },
            |n| format!("{n} clients")
        ),
        profile.trace.write_every_secs,
        profile.trace.context_every_secs,
        profile.trace.checkpoint_every_secs,
        profile.trace.burst_every_secs,
        trace["writeTimeoutMs"]
            .as_u64()
            .unwrap_or(WRITE_TIMEOUT.as_millis() as u64)
    );
    for phase in trace["phases"].as_array().into_iter().flatten() {
        let _ = writeln!(
            md,
            "  - Phase \"{}\": {} clients on {} project(s), {} per artboard, {:.0} s to {:.0} s",
            phase["name"].as_str().unwrap_or_default(),
            phase["clients"],
            phase["projects"],
            phase["writersPerArtboard"],
            phase["startSecs"].as_f64().unwrap_or(0.0),
            phase["endSecs"].as_f64().unwrap_or(0.0)
        );
    }
    let _ = writeln!(md, "- **Git SHA:** `{}`", info(run_info, "git_sha"));
    let _ = writeln!(md, "- **Run folder:** `{}`\n", info(run_info, "run_dir"));

    let _ = writeln!(md, "## Targets\n");
    let _ = writeln!(md, "| Target | Result | Outcome |\n| --- | --- | --- |");
    for row in &rows {
        let _ = writeln!(
            md,
            "| {} | {} | {} |",
            row.target,
            row.result,
            row.verdict.words(short)
        );
    }

    if trace.is_null() {
        let when = died.map_or("early", String::as_str);
        let _ = writeln!(
            md,
            "\n## Writes\n\n{} Latency, clients, live updates, the write queue and history come \
             from the trace's results, so they aren't reported.\n",
            if seeding_only {
                format!(
                    "No client wrote anything: the server stopped {when}, before the trace's \
                     clients started."
                )
            } else {
                format!(
                    "The trace saved no results: the server stopped {when}.{}",
                    if integrity.is_empty() {
                        ""
                    } else {
                        " The integrity check below still compares what the clients had \
                         acknowledged."
                    }
                )
            }
        );
        let _ = writeln!(md, "## Memory and CPU\n");
        // A missing measurement is said so, never shown as zero.
        let rss = if seeding.samples == 0 {
            "RSS not sampled".to_string()
        } else {
            format!(
                "RSS peak {:.1} MiB, last {:.1} MiB",
                mib(seeding.max_rss),
                mib(seeding.last_rss)
            )
        };
        let cpu = if seeding.cpu_samples == 0 {
            "CPU not measured: no whole interval between samples".to_string()
        } else {
            format!(
                "CPU mean {:.1}%, peak {:.1}%",
                seeding.mean_cpu, seeding.max_cpu
            )
        };
        let _ = writeln!(
            md,
            "Process samples every 5 s while the trace ran ({} samples{}): {rss}; {cpu}.\n",
            seeding.samples,
            if seeding_only {
                ", all during seeding"
            } else {
                ""
            },
        );
    } else {
        let _ = writeln!(md, "\n## Write latency by operation type\n");
        let _ = writeln!(
            md,
            "Measured window only; the acknowledged try alone. Strict lint waits are not measured: the \
             trace writes with each project's default checks.\n"
        );
        let _ = writeln!(
            md,
            "| Operation | Count | p50 | p95 | p99 | Max |\n| --- | --- | --- | --- | --- | --- |"
        );
        let row = |md: &mut String, name: &str, stats: &Value| {
            let _ = writeln!(
                md,
                "| {name} | {} | {} | {} | {} | {} |",
                stats["count"],
                ms(&stats["p50"]),
                ms(&stats["p95"]),
                ms(&stats["p99"]),
                ms(&stats["max"])
            );
        };
        for (kind, stats) in trace["byKind"].as_object().into_iter().flatten() {
            row(&mut md, kind, stats);
        }
        row(&mut md, "**all writes**", &trace["writes"]);
        row(
            &mut md,
            "all writes, retries included",
            &trace["writesWithRetries"],
        );

        let totals = &trace["totals"];
        let _ = writeln!(md, "\n## Clients\n");
        let _ = writeln!(
            md,
            "All clients: {} attempted, {} accepted, {} conflicted, {} retried, {} timed out, {} failed.\n",
            totals["attempted"],
            totals["accepted"],
            totals["conflicted"],
            totals["retried"],
            totals["timedOut"],
            totals["failed"]
        );
        let _ = writeln!(
            md,
            "| Client | Phase | Agent | Attempted | Accepted | Conflicted | Retried | Timed out | Failed |\n\
             | --- | --- | --- | --- | --- | --- | --- | --- | --- |"
        );
        for client in trace["clientReports"].as_array().into_iter().flatten() {
            let counters = &client["counters"];
            let _ = writeln!(
                md,
                "| {} | {} | {} | {} | {} | {} | {} | {} | {} |",
                client["index"],
                client["phase"].as_str().unwrap_or_default(),
                client["clientName"].as_str().unwrap_or_default(),
                counters["attempted"],
                counters["accepted"],
                counters["conflicted"],
                counters["retried"],
                counters["timedOut"],
                counters["failed"]
            );
        }

        let live = &trace["live"];
        let _ = writeln!(md, "\n## Live updates\n");
        let _ = writeln!(
            md,
            "End to end, from a client sending a write to its patch arriving on a subscribed socket: \
             p50 {}, p95 {}, p99 {} over {} writes; {} patches, {} resyncs. Commit-to-paint is not \
             measured here: it needs the editor's frame timing.\n",
            ms(&live["endToEnd"]["p50"]),
            ms(&live["endToEnd"]["p95"]),
            ms(&live["endToEnd"]["p99"]),
            live["endToEnd"]["count"],
            live["patches"],
            live["resyncs"]
        );

        let _ = writeln!(md, "## Memory and CPU\n");
        let _ = writeln!(
            md,
            "Process samples every 5 s ({} in the measured window): RSS peak {:.1} MiB, last {:.1} MiB; \
             CPU mean {:.1}%, peak {:.1}%. Quiet window after the trace: CPU mean {:.2}%.\n",
            measured.samples,
            mib(measured.max_rss),
            mib(measured.last_rss),
            measured.mean_cpu,
            measured.max_cpu,
            quiet.mean_cpu
        );

        let _ = writeln!(md, "## Write queue after each burst\n");
        if bursts.is_empty() {
            let _ = writeln!(md, "No measured bursts.\n");
        } else {
            let _ = writeln!(
                md,
                "| Burst at | Deepest queue | Drained after |\n| --- | --- | --- |"
            );
            for burst in &bursts {
                let _ = writeln!(
                    md,
                    "| {:.0} s | {} | {} |",
                    burst["atSecs"].as_f64().unwrap_or(0.0),
                    burst["maxDepth"],
                    burst["drainedMs"]
                        .as_f64()
                        .map_or_else(|| "not within 30 s".into(), |v| format!("{v:.0} ms"))
                );
            }
            let _ = writeln!(md);
        }

        let _ = writeln!(md, "## History\n");
        let _ = writeln!(
            md,
            "Server restart, from start to answering: {} ms.\n",
            info(run_info, "restart_ready_ms")
        );
        for (label, files) in stores {
            let _ = writeln!(
                md,
                "Project files, {label}:\n\n| File | Bytes | Log bytes | Checkpoints | Checkpoint bytes | Open and check |\n| --- | --- | --- | --- | --- | --- |"
            );
            for file in files.as_array().into_iter().flatten() {
                let _ = writeln!(
                    md,
                    "| {} | {} | {} | {} | {} | {:.0} ms |",
                    file["fileName"].as_str().unwrap_or_default(),
                    file["fileBytes"],
                    file["walBytes"],
                    file["checkpoints"],
                    file["snapshotBytes"],
                    file["openMs"].as_f64().unwrap_or(0.0)
                );
            }
            let _ = writeln!(md);
        }
        if short {
            let _ = writeln!(
                md,
                "The 200-checkpoint history measure needs the full run; a short check saves only a few \
                 checkpoints per client.\n"
            );
        }
    }

    let _ = writeln!(md, "## Integrity\n");
    for report in integrity {
        let _ = writeln!(
            md,
            "- **{}** ({}): {} acknowledged writes and {} checkpoints; {} layers compared; \
             child order compared in {} frames{}; receipts {}; {} lost writes, \
             {} lost checkpoints, {} silent conflicts: **{}**",
            report["label"].as_str().unwrap_or_default(),
            report["source"].as_str().unwrap_or_default(),
            report["acknowledgedWrites"],
            report["acknowledgedCheckpoints"],
            report["nodesChecked"],
            report["ordersChecked"].as_u64().unwrap_or(0),
            match report["ordersUnknown"].as_u64().unwrap_or(0) {
                0 => String::new(),
                n => format!(
                    " ({n} not compared: an earlier write there may have landed without being \
                     acknowledged)"
                ),
            },
            if report["receiptsChecked"].as_bool().unwrap_or(false) {
                "compared"
            } else {
                "not readable here"
            },
            report["lostWrites"],
            report["lostCheckpoints"],
            report["silentConflicts"],
            if report["passed"].as_bool().unwrap_or(false) {
                "passed"
            } else {
                "FAILED"
            }
        );
        for problem in report["problems"].as_array().into_iter().flatten().take(10) {
            let _ = writeln!(md, "  - {}", problem.as_str().unwrap_or_default());
        }
    }
    if integrity.is_empty() {
        match died {
            Some(when) => {
                let _ = writeln!(md, "No integrity check ran: the server was killed {when}.");
            }
            None => {
                let _ = writeln!(md, "No integrity check ran.");
            }
        }
    }

    let json = json!({
        "profile": profile.name,
        "shortCheck": short,
        "label": if short { "SHORT CHECK: not a performance gate" } else { "full run" },
        "warmupMinutes": warmup,
        "minutes": minutes,
        "gitSha": info(run_info, "git_sha"),
        "hardware": {
            "chip": info(run_info, "chip"),
            "memory": info(run_info, "memory"),
            "disk": info(run_info, "disk"),
            "os": info(run_info, "os"),
        },
        "server": { "mode": info(run_info, "mode"), "limits": info(run_info, "limits") },
        "dataset": { "projects": projects, "nodes": nodes, "instances": instances },
        "writes": trace["writes"],
        "byKind": trace["byKind"],
        "peakRssMib": if measured.samples == 0 { Value::Null } else { json!(mib(measured.max_rss)) },
        // Set only when the trace saved nothing: how far seeding got, and the
        // peak over the whole time the trace ran, seeding included.
        "seedProgress": if seeding_only { dataset["progress"].clone() } else { Value::Null },
        "runWindowPeakRssMib": if seeding.samples == 0 { Value::Null } else { json!(mib(seeding.max_rss)) },
        "integrityPassed": integrity_passed,
        "integrity": integrity,
        "serverStopped": died,
        "serverExitCode": exit_code,
        "targets": rows.iter().map(|row| json!({
            "target": row.target,
            "result": row.result,
            "outcome": row.verdict.key(),
            "words": row.verdict.words(short),
        })).collect::<Vec<_>>(),
    });
    (md, json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_summary_labels_a_short_check() {
        let profile = Profile::parse(include_str!(
            "../../../../perf/load/profiles/small-server.toml"
        ))
        .unwrap();
        let trace = json!({
            "shortCheck": true,
            "run": { "warmupMinutes": 1.0, "minutes": 5.0 },
            "writes": { "count": 100, "p50": 4.0, "p95": 12.0, "p99": 20.0, "max": 30.0 },
            "byKind": { "textEdit": { "count": 100, "p50": 4.0, "p95": 12.0, "p99": 20.0, "max": 30.0 } },
            "phases": [],
            "server": { "bursts": [ { "atSecs": 120.0, "measured": true, "maxDepth": 3, "drainedMs": 80.0 } ] },
            "live": { "endToEnd": { "count": 0 } },
            "clients": 12,
        });
        let info = parse_info(
            "trace_start_ms=0\ntrace_end_ms=400000\nquiet_start_ms=401000\nquiet_end_ms=430000\n\
             oom_killed=false\nswap_grew=false\nchip=Apple M4\n",
        );
        let samples = parse_samples(
            "100000,104857600,50\n200000,104857600,60\n300000,104857600,40\n405000,104857600,30\n\
             410000,104857600,0.5\n",
        );
        let integrity = vec![
            json!({ "label": "after-run", "passed": true, "lostWrites": 0, "silentConflicts": 0 }),
        ];
        let (md, summary) = render(
            &profile,
            &trace,
            &Value::Null,
            &info,
            &samples,
            &integrity,
            &[],
        );
        assert!(md.contains("SHORT CHECK: not a performance gate"), "{md}");
        assert!(md.contains("met in the short check"), "{md}");
        assert!(!md.contains("| met |"), "{md}");
        assert!(md.contains("Apple M4"));
        assert_eq!(summary["integrityPassed"], true);
        let outcomes: Vec<&str> = summary["targets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["outcome"].as_str().unwrap())
            .collect();
        // p95, RSS, growth, OOM and swap, queue, quiet CPU are met;
        // commit-to-paint is not measured.
        assert_eq!(
            outcomes,
            ["met", "met", "met", "met", "met", "met", "notMeasured"]
        );
    }

    #[test]
    fn trace_summary_reports_a_server_killed_during_seeding() {
        let profile = Profile::parse(include_str!(
            "../../../../perf/load/profiles/small-server.toml"
        ))
        .unwrap();
        let info = parse_info(
            "warmup_minutes=1\nminutes=5\noom_killed=true\nserver_exit_code=137\n\
             server_died=during seeding\n",
        );
        let samples = parse_samples("1000,24012390,0\n6000,1040187392,98\n11000,1131413504,97\n");
        let dataset = json!({
            "progress": seed_progress("5000,0,5000\n9000,1,5000\n10500,0,10000\n", 100_000)
        });
        let (md, summary) = render(&profile, &Value::Null, &dataset, &info, &samples, &[], &[]);
        assert!(md.contains("SHORT CHECK: not a performance gate"), "{md}");
        assert!(md.contains("The server stopped during seeding"), "{md}");
        assert!(md.contains("exit code 137"), "{md}");
        assert!(md.contains("1079.0 MiB at 97% CPU"), "{md}");
        assert!(
            md.contains("Integrity: **not run: the server was killed during seeding**."),
            "{md}"
        );
        assert!(md.contains("Peak RSS 1079.0 MiB while seeding"), "{md}");
        assert!(
            md.contains(&format!(
                "seeding {} projects of 100000 layers each",
                profile.projects()
            )),
            "{md}"
        );
        assert!(
            md.contains(
                "progress recorded in `seed-progress.csv`, 15000 layers were seeded on 2 of the"
            ),
            "{md}"
        );
        assert!(md.contains("clients planned, none started"), "{md}");
        assert!(md.contains("write timeout 10000 ms"), "{md}");
        assert!(md.contains("No client wrote anything"), "{md}");
        assert!(md.contains("peak 1079.0 MiB while seeding"), "{md}");
        assert!(!md.contains("null"), "{md}");
        assert!(!md.contains("()"), "{md}");
        assert_eq!(summary["integrityPassed"], false);
        assert_eq!(summary["seedProgress"]["layers"], 15000);
        assert_eq!(summary["seedProgress"]["projectsStarted"], 2);
        assert_eq!(summary["runWindowPeakRssMib"], 1079.0);
        assert!(summary["peakRssMib"].is_null());
        let oom = summary["targets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| {
                t["target"]
                    .as_str()
                    .unwrap()
                    .starts_with("No out-of-memory")
            })
            .unwrap();
        assert_eq!(oom["outcome"], "missed", "{oom}");
    }

    #[test]
    fn trace_seed_progress_reads_only_whole_lines() {
        assert!(seed_progress("", 100).is_null());
        assert!(seed_progress("5000,0,50", 100).is_null());
        let progress = seed_progress("5000,0,50\n6000,1,7,9\n7000,0,100\n8000,1,4", 100);
        assert_eq!(progress["layers"], 100);
        assert_eq!(progress["projectsStarted"], 1);
        assert_eq!(progress["projectsComplete"], 1);
    }

    #[test]
    fn trace_summary_says_when_no_seeding_progress_was_recorded() {
        let profile = Profile::parse(include_str!(
            "../../../../perf/load/profiles/small-server.toml"
        ))
        .unwrap();
        let info = parse_info("server_exit_code=137\nserver_died=during seeding\n");
        let dataset = json!({ "progress": seed_progress("", 100_000) });
        let (md, summary) = render(&profile, &Value::Null, &dataset, &info, &[], &[], &[]);
        assert!(md.contains("No seeding progress was recorded"), "{md}");
        assert!(md.contains("RSS not sampled; CPU not measured"), "{md}");
        assert!(!md.contains("0.0 MiB"), "{md}");
        assert!(!md.contains("0 layers were seeded"), "{md}");
        assert!(summary["seedProgress"].is_null());
    }

    #[test]
    fn trace_summary_says_when_no_burst_drained() {
        let profile = Profile::parse(include_str!(
            "../../../../perf/load/profiles/small-server.toml"
        ))
        .unwrap();
        let trace = json!({
            "shortCheck": true,
            "run": { "warmupMinutes": 1.0, "minutes": 5.0 },
            "server": { "bursts": [
                { "atSecs": 120.0, "measured": true, "maxDepth": 84, "drainedMs": null },
                { "atSecs": 180.0, "measured": true, "maxDepth": 86, "drainedMs": null }
            ] },
        });
        let (md, _) = render(
            &profile,
            &trace,
            &Value::Null,
            &BTreeMap::new(),
            &[],
            &[],
            &[],
        );
        assert!(
            md.contains("2 bursts, deepest queue 86, none drained within"),
            "{md}"
        );
        assert!(!md.contains("slowest drain 0 ms"), "{md}");
    }
}
