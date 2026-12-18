//! Load profiles, written in TOML under `perf/load/profiles/`.
//!
//! A profile names the dataset (projects, nodes per project, artboards), the
//! phases of the measured time (how many projects and writers each), the
//! trace's cadence and the targets the summary reports against. The run's
//! length comes from the command line; a run shorter than the profile's full
//! length is a short check, not a performance gate.

use crate::{Result, SimError, fail};
use serde::{Deserialize, Serialize};
use std::{path::Path, time::Duration};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub name: String,
    /// What the profile stands for, printed in the summary.
    pub description: String,
    /// The full run's warmup and measured length, in minutes.
    pub full_warmup_minutes: f64,
    pub full_minutes: f64,
    /// Layers stored in each project before the trace starts.
    pub nodes_per_project: usize,
    /// Artboards per project; the seeded layers are spread across them.
    pub artboards_per_project: usize,
    /// Each writer keeps about this many of its own layers.
    #[serde(default = "default_writer_target")]
    pub writer_target_nodes: usize,
    /// Seed for the trace's choices.
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default)]
    pub trace: Cadence,
    pub targets: Targets,
    pub phases: Vec<Phase>,
}

fn default_writer_target() -> usize {
    300
}

fn default_seed() -> u64 {
    1
}

/// How often each client acts (plan section 6, synthetic trace).
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Cadence {
    /// One write batch every this many seconds.
    pub write_every_secs: f64,
    /// Reads context every this many seconds.
    pub context_every_secs: f64,
    /// Saves a named checkpoint every this many seconds.
    pub checkpoint_every_secs: f64,
    /// Every client writes at once every this many seconds.
    pub burst_every_secs: f64,
}

impl Default for Cadence {
    fn default() -> Self {
        Self {
            write_every_secs: 2.0,
            context_every_secs: 10.0,
            checkpoint_every_secs: 600.0,
            burst_every_secs: 60.0,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Targets {
    /// Write acknowledgement p95.
    pub write_p95_ms: f64,
    /// Resident memory at steady state, when the profile has a cap.
    #[serde(default)]
    pub rss_mib: Option<f64>,
    /// Commit-to-paint p95 with an editor connected.
    #[serde(default)]
    pub commit_to_paint_p95_ms: Option<f64>,
    /// How long the write queue may take to drain after a burst.
    #[serde(default = "default_drain")]
    pub queue_drain_secs: f64,
}

fn default_drain() -> f64 {
    10.0
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Phase {
    pub name: String,
    /// Share of the measured minutes.
    pub share: f64,
    pub projects: usize,
    pub writers_per_project: usize,
    /// Writers that share one artboard (each still edits only its own layers).
    #[serde(default = "one")]
    pub writers_per_artboard: usize,
}

fn one() -> usize {
    1
}

impl Profile {
    pub fn parse(text: &str) -> Result<Self> {
        let profile: Profile = toml::from_str(text)
            .map_err(|err| SimError(format!("The profile is invalid: {err}")))?;
        profile.validate()?;
        Ok(profile)
    }

    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .map_err(|err| SimError(format!("Couldn't read {}: {err}.", path.display())))?;
        Self::parse(&text)
    }

    fn validate(&self) -> Result<()> {
        if self.phases.is_empty() {
            return fail("The profile has no phases.");
        }
        for phase in &self.phases {
            if !phase.share.is_finite() || phase.share <= 0.0 {
                return fail(format!(
                    "Phase `{}` has share {}; each share must be above 0.",
                    phase.name, phase.share
                ));
            }
        }
        // The summary reports phases by name, so names must be unique.
        let mut names = std::collections::BTreeSet::new();
        for phase in &self.phases {
            if !names.insert(phase.name.as_str()) {
                return fail(format!("Two phases are named `{}`.", phase.name));
            }
        }
        let cadence = [
            ("write_every_secs", self.trace.write_every_secs),
            ("context_every_secs", self.trace.context_every_secs),
            ("checkpoint_every_secs", self.trace.checkpoint_every_secs),
            ("burst_every_secs", self.trace.burst_every_secs),
        ];
        for (name, value) in cadence {
            if !value.is_finite() || value <= 0.0 {
                return fail(format!("`{name}` is {value}; it must be above 0."));
            }
        }
        for (name, value) in [
            ("full_warmup_minutes", self.full_warmup_minutes),
            ("full_minutes", self.full_minutes),
        ] {
            RunLength::check_minutes(name, value)?;
        }
        let shares: f64 = self.phases.iter().map(|p| p.share).sum();
        if (shares - 1.0).abs() > 1e-6 {
            return fail(format!("The phase shares add up to {shares}, not 1."));
        }
        if self.artboards_per_project == 0 || self.nodes_per_project == 0 {
            return fail("A profile needs at least one artboard and one node per project.");
        }
        if self.nodes_per_project < self.artboards_per_project {
            return fail(format!(
                "Each artboard starts with a root layer, so {} artboards need at least {} \
                 layers per project, not {}.",
                self.artboards_per_project, self.artboards_per_project, self.nodes_per_project
            ));
        }
        for phase in &self.phases {
            if phase.projects == 0
                || phase.writers_per_project == 0
                || phase.writers_per_artboard == 0
            {
                return fail(format!(
                    "Phase `{}` needs projects and writers.",
                    phase.name
                ));
            }
            let artboards = phase
                .writers_per_project
                .div_ceil(phase.writers_per_artboard);
            if artboards > self.artboards_per_project {
                return fail(format!(
                    "Phase `{}` needs {artboards} artboards per project; the profile has {}.",
                    phase.name, self.artboards_per_project
                ));
            }
        }
        Ok(())
    }

    /// Projects the dataset needs: the most any phase uses.
    pub fn projects(&self) -> usize {
        self.phases.iter().map(|p| p.projects).max().unwrap_or(1)
    }

    /// Every client the trace would start, across all phases.
    pub fn planned_clients(&self) -> usize {
        self.phases
            .iter()
            .map(|p| p.projects * p.writers_per_project)
            .sum()
    }

    /// The most writers active at once.
    pub fn peak_writers(&self) -> usize {
        self.phases
            .iter()
            .map(|p| p.projects * p.writers_per_project)
            .max()
            .unwrap_or(0)
    }
}

/// The length of one run, from the command line.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunLength {
    pub warmup_minutes: f64,
    pub minutes: f64,
}

/// When one phase runs, from the trace's start.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Window {
    pub start: Duration,
    pub end: Duration,
}

/// A run may last at most this many minutes, warmup included.
const MAX_MINUTES: f64 = 7.0 * 24.0 * 60.0;

impl RunLength {
    fn check_minutes(name: &str, value: f64) -> Result<()> {
        if !value.is_finite() || !(0.0..=MAX_MINUTES).contains(&value) {
            return fail(format!(
                "{name} is {value}; it must be between 0 and {MAX_MINUTES} minutes."
            ));
        }
        Ok(())
    }

    /// Checks the lengths before anything touches the server: both finite,
    /// at most a week, a warmup of 0 or more and a measured time above 0.
    pub fn validate(&self) -> Result<()> {
        Self::check_minutes("The warmup", self.warmup_minutes)?;
        Self::check_minutes("The run length", self.minutes)?;
        if self.minutes <= 0.0 {
            return fail("The run length must be above 0 minutes.");
        }
        if self.warmup_minutes + self.minutes > MAX_MINUTES {
            return fail(format!(
                "The warmup and run length add up to {} minutes; together they must be at most \
                 {MAX_MINUTES}.",
                self.warmup_minutes + self.minutes
            ));
        }
        Ok(())
    }

    pub fn warmup(&self) -> Duration {
        Duration::from_secs_f64(self.warmup_minutes.max(0.0) * 60.0)
    }

    pub fn total(&self) -> Duration {
        self.warmup() + Duration::from_secs_f64(self.minutes.max(0.0) * 60.0)
    }

    /// Shorter than the profile's full run: a short check, not a gate.
    pub fn is_short(&self, profile: &Profile) -> bool {
        self.minutes + 1e-9 < profile.full_minutes
            || self.warmup_minutes + 1e-9 < profile.full_warmup_minutes
    }

    /// Each phase's window. The first phase also runs the warmup.
    pub fn windows(&self, profile: &Profile) -> Vec<Window> {
        let measured = self.minutes.max(0.0) * 60.0;
        let mut at = self.warmup().as_secs_f64();
        let mut out = Vec::new();
        for (index, phase) in profile.phases.iter().enumerate() {
            let start = if index == 0 { 0.0 } else { at };
            at += phase.share * measured;
            let end = if index + 1 == profile.phases.len() {
                self.total().as_secs_f64()
            } else {
                at
            };
            out.push(Window {
                start: Duration::from_secs_f64(start),
                end: Duration::from_secs_f64(end),
            });
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SMALL: &str = include_str!("../../../../perf/load/profiles/small-server.toml");
    const STRETCH: &str = include_str!("../../../../perf/load/profiles/mac-mini-stretch.toml");

    #[test]
    fn trace_profiles_parse_with_the_plan_numbers() {
        let small = Profile::parse(SMALL).expect("small-server");
        assert_eq!(small.name, "small-server");
        assert_eq!(small.nodes_per_project, 100_000);
        assert_eq!(small.full_warmup_minutes, 10.0);
        assert_eq!(small.full_minutes, 480.0);
        assert_eq!(small.targets.write_p95_ms, 100.0);
        assert_eq!(small.targets.rss_mib, Some(512.0));
        assert_eq!(small.phases.len(), 2);
        assert_eq!(
            small.phases[0].projects * small.phases[0].writers_per_project,
            6
        );
        assert_eq!(small.phases[1].projects, 1);
        assert_eq!(small.phases[1].writers_per_project, 6);
        assert_eq!(small.trace.write_every_secs, 2.0);

        let stretch = Profile::parse(STRETCH).expect("mac-mini-stretch");
        assert_eq!(stretch.name, "mac-mini-stretch");
        assert!(stretch.nodes_per_project >= 100_000);
        assert_eq!(stretch.peak_writers(), 100);
        assert!(stretch.planned_clients() >= stretch.peak_writers());
        assert_eq!(
            small.planned_clients(),
            small.phases[0].projects * small.phases[0].writers_per_project + 6
        );
        assert_eq!(stretch.full_minutes, 1440.0);
        assert_eq!(stretch.targets.write_p95_ms, 50.0);
    }

    #[test]
    fn trace_short_runs_are_labelled_and_split() {
        let small = Profile::parse(SMALL).unwrap();
        let short = RunLength {
            warmup_minutes: 1.0,
            minutes: 5.0,
        };
        assert!(short.is_short(&small));
        let full = RunLength {
            warmup_minutes: 10.0,
            minutes: 480.0,
        };
        assert!(!full.is_short(&small));
        let windows = short.windows(&small);
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].start, Duration::ZERO);
        assert_eq!(windows[0].end, Duration::from_secs(60 + 150));
        assert_eq!(windows[1].start, Duration::from_secs(60 + 150));
        assert_eq!(windows[1].end, Duration::from_secs(360));
    }

    #[test]
    fn trace_run_lengths_stay_within_a_week_in_all() {
        let length = |warmup_minutes, minutes| RunLength {
            warmup_minutes,
            minutes,
        };
        assert!(length(0.0, 5.0).validate().is_ok());
        assert!(length(10.0, 1440.0).validate().is_ok());
        assert!(length(MAX_MINUTES, MAX_MINUTES).validate().is_err());
        assert!(length(1.0, MAX_MINUTES).validate().is_err());
        assert!(length(f64::INFINITY, 5.0).validate().is_err());
        assert!(length(1.0, 0.0).validate().is_err());
    }
}
