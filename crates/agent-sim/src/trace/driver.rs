//! Runs the trace: seeds the dataset, starts every client in its phase,
//! watches live updates and the server's queue, and writes `trace.json`,
//! `dataset.json` and the ledger `acks.jsonl` to the run folder.

use super::{
    conn::Server,
    dataset::write_json,
    ledger::LedgerWriter,
    mix::OpKind,
    probe::{self, BurstLog, BurstPlan, ProbeReport},
    profile::{Profile, RunLength},
    seed,
    stats::{Counters, Percentiles, Samples},
    viewer::{self, ViewerReport},
    writer::{ClientReport, Plan, SentLog, Shared, WRITE_TIMEOUT, Writer},
};
use crate::{Result, SimError};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{Arc, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::watch;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhaseReport {
    pub name: String,
    pub start_secs: f64,
    pub end_secs: f64,
    pub projects: usize,
    pub clients: usize,
    pub writers_per_artboard: usize,
    /// Acknowledged writes in the measured part of the phase.
    pub writes: Percentiles,
    pub by_kind: BTreeMap<String, Percentiles>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveReport {
    /// Client send to patch arrival on a subscribed socket.
    pub end_to_end: Percentiles,
    pub patches: u64,
    pub resyncs: u64,
    pub viewers: Vec<ViewerReport>,
    pub commit_to_paint: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceReport {
    pub profile: String,
    pub description: String,
    pub short_check: bool,
    pub run: RunLength,
    pub full_warmup_minutes: f64,
    pub full_minutes: f64,
    pub url: String,
    pub tag: String,
    pub started_unix: u64,
    /// The measured window by the wall clock (epoch ms), for picking the
    /// process samples that belong to it.
    pub measure_start_unix_ms: u64,
    pub measure_end_unix_ms: u64,
    pub seconds: f64,
    pub seed_seconds: f64,
    pub clients: usize,
    pub write_timeout_ms: u128,
    pub phases: Vec<PhaseReport>,
    /// Acknowledged try alone, by op kind, plus `checkpoint` and `context`.
    pub by_kind: BTreeMap<String, Percentiles>,
    /// Every write of the mix together.
    pub writes: Percentiles,
    /// First try to acknowledgement, retries included.
    pub writes_with_retries: Percentiles,
    pub totals: Counters,
    pub client_reports: Vec<ClientReport>,
    pub live: LiveReport,
    pub server: ProbeReport,
}

fn by_kind(samples: &Samples) -> BTreeMap<String, Percentiles> {
    samples
        .ack
        .iter()
        .map(|(kind, values)| (kind.clone(), Percentiles::of(values)))
        .collect()
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

/// How many clients write on each burst mark.
pub fn burst_counts(plans: &[Plan], period: f64) -> BurstPlan {
    BurstPlan::new(period, plans.iter().map(|plan| (plan.start, plan.end)))
}

pub fn tag() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    format!("{:x}", nanos & 0xff_ffff_ffff)
}

/// Every client of the run, phase by phase.
pub fn plans(
    profile: &Profile,
    run: &RunLength,
    projects: &[String],
    artboards: &[Vec<String>],
) -> Vec<Plan> {
    let mut plans = Vec::new();
    let mut artboard_offset = 0usize;
    let total: usize = profile
        .phases
        .iter()
        .map(|phase| phase.projects * phase.writers_per_project)
        .sum();
    for (phase, window) in profile.phases.iter().zip(run.windows(profile)) {
        for p in 0..phase.projects {
            for w in 0..phase.writers_per_project {
                let board = artboard_offset + w / phase.writers_per_artboard.max(1);
                let list = &artboards[p % artboards.len()];
                plans.push(Plan {
                    index: plans.len(),
                    clients: total,
                    phase: phase.name.clone(),
                    project: projects[p % projects.len()].clone(),
                    artboard: list[board % list.len()].clone(),
                    start: window.start.as_secs_f64(),
                    end: window.end.as_secs_f64(),
                });
            }
        }
        artboard_offset += phase
            .writers_per_project
            .div_ceil(phase.writers_per_artboard.max(1));
    }
    plans
}

pub async fn run(
    server: &Server,
    profile: &Profile,
    length: RunLength,
    out: &Path,
) -> Result<TraceReport> {
    std::fs::create_dir_all(out)
        .map_err(|err| SimError(format!("Couldn't make {}: {err}", out.display())))?;
    let started_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default();
    let tag = tag();
    eprintln!(
        "Seeding {} projects of {} layers for {} ...",
        profile.projects(),
        profile.nodes_per_project,
        profile.name
    );
    let dataset = seed::seed(server, profile, &tag, Some(&out.join("seed-progress.csv"))).await?;
    dataset.save(&out.join("dataset.json"))?;
    eprintln!(
        "Seeded {} layers ({} linked instances) in {:.1} s",
        dataset.total_nodes(),
        dataset.total_instances(),
        dataset.seconds
    );

    let projects: Vec<String> = dataset.projects.iter().map(|p| p.id.clone()).collect();
    let artboards: Vec<Vec<String>> = dataset
        .projects
        .iter()
        .map(|p| p.artboards.clone())
        .collect();
    let plans = plans(profile, &length, &projects, &artboards);
    let ledger = Arc::new(LedgerWriter::create(&out.join("acks.jsonl"))?);
    let sent: SentLog = Arc::default();
    let bursts: BurstLog = Arc::default();
    let shared = Shared {
        server: server.clone(),
        ledger: ledger.clone(),
        sent: sent.clone(),
        cadence: profile.trace.clone(),
        target_nodes: profile.writer_target_nodes,
        seed: profile.seed,
        tag: tag.clone(),
        measure_from: length.warmup().as_secs_f64(),
        bursts: bursts.clone(),
    };

    // Viewers first, so every write of the trace reaches them.
    let watched: BTreeSet<(String, String)> = plans
        .iter()
        .map(|plan| (plan.project.clone(), plan.artboard.clone()))
        .collect();
    // Each viewer reads its socket from the moment it is subscribed, so
    // the server never drops it as idle while the clients start.
    let measure_from: Arc<OnceLock<Instant>> = Arc::default();
    let (stop, stopped) = watch::channel(false);
    let mut viewers = Vec::new();
    for (project, artboard) in &watched {
        let socket = viewer::connect(server, project, artboard).await?;
        viewers.push(tokio::spawn(viewer::watch(
            socket,
            project.clone(),
            artboard.clone(),
            sent.clone(),
            measure_from.clone(),
            stopped.clone(),
        )));
    }

    eprintln!("Starting {} clients ...", plans.len());
    let mut setups = Vec::new();
    for plan in plans.clone() {
        let shared = shared.clone();
        setups.push(tokio::spawn(
            async move { Writer::setup(plan, shared).await },
        ));
    }
    let mut writers = Vec::new();
    for setup in setups {
        writers.push(
            setup
                .await
                .map_err(|err| SimError(format!("A client stopped while starting: {err}")))??,
        );
    }

    let t0 = Instant::now() + Duration::from_secs(2);
    let t0_unix_ms = unix_ms() + 2_000;
    let _ = measure_from.set(t0 + length.warmup());
    let end = length.total().as_secs_f64();
    let measure_start_unix_ms = t0_unix_ms + length.warmup().as_millis() as u64;
    let measure_end_unix_ms = t0_unix_ms + length.total().as_millis() as u64;
    let probe = tokio::spawn(probe::run(
        server.clone(),
        t0,
        profile.trace.burst_every_secs,
        length.warmup().as_secs_f64(),
        end,
        burst_counts(&plans, profile.trace.burst_every_secs),
        bursts.clone(),
        stopped.clone(),
    ));
    eprintln!(
        "Running {} for {:.0} s ({:.0} s warmup) ...",
        profile.name,
        end,
        length.warmup().as_secs_f64()
    );
    let mut running = Vec::new();
    for writer in writers {
        running.push(tokio::spawn(writer.run(t0)));
    }
    let mut client_reports = Vec::new();
    let mut errors = Vec::new();
    for task in running {
        match task.await {
            Ok(Ok(report)) => client_reports.push(report),
            Ok(Err(err)) => errors.push(err.0),
            Err(err) => errors.push(format!("A client stopped: {err}")),
        }
    }
    // Let the last patches arrive, then stop watching.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let _ = stop.send(true);
    let mut viewer_reports = Vec::new();
    for task in viewers {
        if let Ok(report) = task.await {
            viewer_reports.push(report);
        }
    }
    let server_report = probe.await.unwrap_or_default();
    ledger.flush()?;
    if !errors.is_empty() {
        return Err(SimError(format!(
            "{} client(s) stopped: {}",
            errors.len(),
            errors.join("; ")
        )));
    }

    let mut all = Samples::default();
    let mut totals = Counters::default();
    for report in &client_reports {
        all.merge(report.samples.clone());
        totals.add(&report.counters);
    }
    let measured_start = length.warmup().as_secs_f64();
    let phases = profile
        .phases
        .iter()
        .zip(length.windows(profile))
        .map(|(phase, window)| {
            let mut samples = Samples::default();
            let mut clients = 0;
            for report in client_reports.iter().filter(|r| r.phase == phase.name) {
                clients += 1;
                samples.merge(report.samples.clone());
            }
            PhaseReport {
                name: phase.name.clone(),
                start_secs: window.start.as_secs_f64().max(measured_start),
                end_secs: window.end.as_secs_f64(),
                projects: phase.projects,
                clients,
                writers_per_artboard: phase.writers_per_artboard,
                writes: Percentiles::of(&samples.writes()),
                by_kind: by_kind(&samples),
            }
        })
        .collect();
    let end_to_end: Vec<f64> = viewer_reports
        .iter()
        .flat_map(|v| v.end_to_end_ms.iter().copied())
        .collect();
    let report = TraceReport {
        profile: profile.name.clone(),
        description: profile.description.clone(),
        short_check: length.is_short(profile),
        run: length,
        full_warmup_minutes: profile.full_warmup_minutes,
        full_minutes: profile.full_minutes,
        url: server.url.clone(),
        tag,
        started_unix,
        measure_start_unix_ms,
        measure_end_unix_ms,
        seconds: end,
        seed_seconds: dataset.seconds,
        clients: client_reports.len(),
        write_timeout_ms: WRITE_TIMEOUT.as_millis(),
        phases,
        by_kind: by_kind(&all),
        writes: Percentiles::of(&all.writes()),
        writes_with_retries: Percentiles::of(&all.total),
        totals,
        client_reports,
        live: LiveReport {
            end_to_end: Percentiles::of(&end_to_end),
            patches: viewer_reports.iter().map(|v| v.patches).sum(),
            resyncs: viewer_reports.iter().map(|v| v.resyncs).sum(),
            viewers: viewer_reports,
            commit_to_paint: "not measured by this harness: it needs the editor's frame timing",
        },
        server: server_report,
    };
    write_json(&out.join("trace.json"), &report)?;
    let kinds: Vec<&str> = OpKind::ALL.iter().map(|k| k.key()).collect();
    eprintln!(
        "Done: {} writes acknowledged, p95 {:.1} ms ({})",
        report.totals.accepted,
        report.writes.p95,
        kinds.join(", ")
    );
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::trace::writer::burst_marks;

    #[test]
    fn trace_plans_follow_the_profile_phases() {
        let profile = Profile::parse(include_str!(
            "../../../../perf/load/profiles/small-server.toml"
        ))
        .unwrap();
        let run = RunLength {
            warmup_minutes: 1.0,
            minutes: 5.0,
        };
        let projects: Vec<String> = (0..6).map(|p| format!("prj_{p}")).collect();
        let artboards: Vec<Vec<String>> = (0..6)
            .map(|p| (0..20).map(|a| format!("ab_{p}_{a}")).collect())
            .collect();
        let plans = plans(&profile, &run, &projects, &artboards);
        assert_eq!(plans.len(), 12);
        // First half: six projects, one client each, from the start.
        let first: Vec<_> = plans.iter().filter(|p| p.start == 0.0).collect();
        assert_eq!(first.len(), 6);
        let projects_used: BTreeSet<_> = first.iter().map(|p| p.project.clone()).collect();
        assert_eq!(projects_used.len(), 6);
        // Second half: six clients on one project, two per artboard, on
        // artboards the first half did not use.
        let second: Vec<_> = plans.iter().filter(|p| p.start > 0.0).collect();
        assert_eq!(second.len(), 6);
        assert!(
            second
                .iter()
                .all(|p| p.project == "prj_0" && p.start == 210.0)
        );
        let boards: BTreeSet<_> = second.iter().map(|p| p.artboard.clone()).collect();
        assert_eq!(boards.len(), 3);
        assert!(!boards.contains("ab_0_0"));
        let indexes: BTreeSet<_> = plans.iter().map(|p| p.index).collect();
        assert_eq!(indexes.len(), 12);
    }

    #[test]
    fn trace_bursts_start_on_a_phase_that_begins_at_a_mark() {
        // A phase that starts the trace writes first at the first mark.
        let marks = |start, end| burst_marks(start, end, 60.0).collect::<Vec<_>>();
        assert_eq!(marks(0.0, 200.0), vec![1, 2, 3]);
        // A phase that starts on a mark writes on that mark; the phase
        // before it stops just short of it.
        assert_eq!(marks(0.0, 180.0), vec![1, 2]);
        assert_eq!(marks(180.0, 300.0), vec![3, 4]);
        // Between marks, the next mark.
        assert_eq!(marks(210.0, 360.0), vec![4, 5]);
        let plans = vec![
            Plan {
                index: 0,
                clients: 2,
                phase: "a".into(),
                project: "p".into(),
                artboard: "b".into(),
                start: 0.0,
                end: 180.0,
            },
            Plan {
                index: 1,
                clients: 2,
                phase: "b".into(),
                project: "p".into(),
                artboard: "b".into(),
                start: 180.0,
                end: 300.0,
            },
        ];
        let counts = burst_counts(&plans, 60.0);
        let on: Vec<usize> = (0..=5).map(|mark| counts.clients_on(mark)).collect();
        assert_eq!(on, vec![0, 1, 1, 1, 1, 0]);
        // A tiny period over a long phase stays cheap: nothing is listed.
        let long = burst_counts(&plans[..1], 0.001);
        assert_eq!(long.clients_on(179_999), 1);
        assert_eq!(long.clients_on(180_000), 0);
    }
}
