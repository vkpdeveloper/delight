//! Runs a script: every agent at once, each write timed from request to
//! acknowledgement.

use crate::{
    Result, SimError,
    mcp::{Identity, McpClient},
    script::{AgentScript, Script},
};
use serde_json::{Value, json};
use std::{
    net::SocketAddr,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// What one agent did.
#[derive(Clone, Debug)]
pub struct AgentReport {
    pub client_name: String,
    pub display_name: String,
    pub client_kind: String,
    pub model: String,
    pub reasoning_effort: String,
    pub node_id: String,
    /// Acknowledgement time of each committed write's final attempt, in
    /// milliseconds: what the runtime took.
    pub acks_ms: Vec<f64>,
    /// Time from each write's first attempt to its commit, retries after
    /// losing a race included, in milliseconds: what the agent waited.
    pub commits_ms: Vec<f64>,
    /// Writes refused because another agent got there first, then retried.
    pub retries: u64,
    pub failures: u64,
    pub last_failure: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Report {
    pub name: String,
    pub note: Option<String>,
    pub elapsed: Duration,
    pub agents: Vec<AgentReport>,
}

/// The value at `p` (0 to 100) of sorted samples, nearest rank.
pub fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1]
}

impl Report {
    /// Every committed write's acknowledgement time, sorted.
    pub fn acks(&self) -> Vec<f64> {
        let mut all: Vec<f64> = self
            .agents
            .iter()
            .flat_map(|agent| agent.acks_ms.iter().copied())
            .collect();
        all.sort_by(f64::total_cmp);
        all
    }

    /// Every committed write's time from first attempt to commit, sorted.
    pub fn commits(&self) -> Vec<f64> {
        let mut all: Vec<f64> = self
            .agents
            .iter()
            .flat_map(|agent| agent.commits_ms.iter().copied())
            .collect();
        all.sort_by(f64::total_cmp);
        all
    }

    pub fn committed(&self) -> usize {
        self.agents.iter().map(|agent| agent.acks_ms.len()).sum()
    }

    pub fn failures(&self) -> u64 {
        self.agents.iter().map(|agent| agent.failures).sum()
    }

    pub fn json(&self) -> Value {
        let acks = self.acks();
        let commits = self.commits();
        json!({
            "name": self.name,
            "seconds": self.elapsed.as_secs_f64(),
            "writers": self.agents.len(),
            "committed": self.committed(),
            "retries": self.agents.iter().map(|a| a.retries).sum::<u64>(),
            "failures": self.failures(),
            "ackMs": {
                "p50": percentile(&acks, 50.0),
                "p95": percentile(&acks, 95.0),
                "p99": percentile(&acks, 99.0),
                "max": acks.last().copied().unwrap_or(0.0),
            },
            "commitMs": {
                "p50": percentile(&commits, 50.0),
                "p95": percentile(&commits, 95.0),
                "p99": percentile(&commits, 99.0),
                "max": commits.last().copied().unwrap_or(0.0),
            },
        })
    }

    /// A readable summary.
    pub fn text(&self) -> String {
        let acks = self.acks();
        let commits = self.commits();
        let mut out = format!(
            "{}: {} writers, {} writes committed in {:.0} s\n",
            self.name,
            self.agents.len(),
            self.committed(),
            self.elapsed.as_secs_f64()
        );
        if let Some(note) = &self.note {
            out.push_str(&format!("{note}\n"));
        }
        out.push_str(&format!(
            "write ack p50 {:.1} ms, p95 {:.1} ms, p99 {:.1} ms, max {:.1} ms\n",
            percentile(&acks, 50.0),
            percentile(&acks, 95.0),
            percentile(&acks, 99.0),
            acks.last().copied().unwrap_or(0.0)
        ));
        out.push_str(&format!(
            "first try to commit (retries included) p50 {:.1} ms, p95 {:.1} ms, p99 {:.1} ms, max {:.1} ms\n",
            percentile(&commits, 50.0),
            percentile(&commits, 95.0),
            percentile(&commits, 99.0),
            commits.last().copied().unwrap_or(0.0)
        ));
        for agent in &self.agents {
            out.push_str(&format!(
                "  {} ({}, {}, {} {}): {} committed, {} retried, {} failed{}\n",
                agent.display_name,
                agent.client_name,
                agent.client_kind,
                agent.model,
                agent.reasoning_effort,
                agent.acks_ms.len(),
                agent.retries,
                agent.failures,
                agent
                    .last_failure
                    .as_deref()
                    .map(|f| format!(" (last: {f})"))
                    .unwrap_or_default()
            ));
        }
        out
    }
}

fn nonce() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    format!("{:x}", nanos & 0xffff_ffff_ffff)
}

/// The project's generation and the artboard's revision, as the agent
/// believes them.
struct Expect {
    generation: u64,
    revision: u64,
}

impl Expect {
    /// Takes the revisions from a stale or conflict error.
    fn catch_up(&mut self, error: &Value, artboard: &str) -> bool {
        let current = &error["current"];
        let mut moved = false;
        if let Some(generation) = current["generation"].as_u64() {
            moved |= generation != self.generation;
            self.generation = generation;
        }
        if let Some(revision) = current["artboards"][artboard].as_u64() {
            moved |= revision != self.revision;
            self.revision = revision;
        }
        moved
    }
}

fn is_race(error: &Value) -> bool {
    matches!(
        error["code"].as_str(),
        Some("stale_revision" | "stale_generation" | "conflict")
    )
}

fn write_args(
    script: &Script,
    agent: &AgentScript,
    expect: &Expect,
    operation_id: &str,
    op: Value,
    label: &str,
) -> Value {
    json!({
        "projectId": script.project,
        "operationId": operation_id,
        "expect": {
            "generation": expect.generation,
            "artboards": { (agent.artboard.as_str()): expect.revision },
        },
        "ops": [op],
        "label": label,
    })
}

/// A committed write's timings, in milliseconds.
#[derive(Clone, Copy, Debug)]
struct Committed {
    /// The committed attempt alone.
    ack: f64,
    /// From the first attempt to the commit, retries included.
    total: f64,
}

/// Sends a write until it commits, catching up after races.
async fn commit(
    client: &mut McpClient,
    report: &mut AgentReport,
    expect: &mut Expect,
    args: impl Fn(&Expect) -> Value,
    artboard: &str,
) -> Result<Option<Committed>> {
    let first = Instant::now();
    for _ in 0..50 {
        let started = Instant::now();
        let answer = client.call("write", args(expect)).await?;
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        match answer {
            Ok(result) => {
                if let Some(revision) = result["artboards"][artboard].as_u64() {
                    expect.revision = revision;
                }
                if let Some(generation) = result["generation"].as_u64() {
                    expect.generation = generation;
                }
                return Ok(Some(Committed {
                    ack: elapsed,
                    total: first.elapsed().as_secs_f64() * 1000.0,
                }));
            }
            Err(error) if is_race(&error) && expect.catch_up(&error, artboard) => {
                report.retries += 1;
            }
            Err(error) => {
                report.failures += 1;
                report.last_failure = Some(format!(
                    "{}: {}",
                    error["code"].as_str().unwrap_or("error"),
                    error["message"].as_str().unwrap_or_default()
                ));
                return Ok(None);
            }
        }
    }
    report.failures += 1;
    report.last_failure = Some("lost 50 races in a row".into());
    Ok(None)
}

async fn run_agent(
    addr: SocketAddr,
    token: String,
    script: Script,
    index: usize,
    deadline: Instant,
) -> Result<AgentReport> {
    let agent = script.agents[index].clone();
    let mut client = McpClient::connect(
        addr,
        &token,
        Identity {
            client_name: agent.client_name.clone(),
            client_version: agent.client_version.clone(),
            model: agent.model.clone(),
            reasoning_effort: agent.reasoning_effort.clone(),
            client_kind: agent.client_kind.clone(),
        },
    )
    .await?;
    let context = client.declare(&script.project).await?;
    let actor = &context["actor"];
    let tag = nonce();
    let mut report = AgentReport {
        client_name: agent.client_name.clone(),
        display_name: actor["displayName"].as_str().unwrap_or_default().into(),
        client_kind: actor["agent"]["clientKind"]
            .as_str()
            .unwrap_or_default()
            .into(),
        model: actor["agent"]["model"].as_str().unwrap_or_default().into(),
        reasoning_effort: actor["agent"]["reasoningEffort"]
            .as_str()
            .unwrap_or_default()
            .into(),
        node_id: format!("n_sim{index:02}{tag}"),
        acks_ms: Vec::new(),
        commits_ms: Vec::new(),
        retries: 0,
        failures: 0,
        last_failure: None,
    };
    let mut expect = Expect {
        generation: context["project"]["generation"].as_u64().unwrap_or(0),
        revision: 0,
    };
    let component = delight_starter::component("Button")
        .map(|button| button.id.0.clone())
        .ok_or_else(|| SimError("The starter library has no Button.".into()))?;

    // Learn the artboard's revision and add this agent's Button; not timed.
    let node = report.node_id.clone();
    let insert = json!({
        "op": "insertNodes",
        "parent": { "artboardId": agent.artboard, "nodeId": agent.parent },
        "position": { "kind": "end" },
        "nodes": [{
            "id": node,
            "kind": "instance",
            "name": "Simulated button",
            "instance": {
                "componentId": component,
                "variants": { "variant": "default", "size": "default" },
                "props": { "label": "Start" },
            },
        }],
    });
    let setup_id = format!("op_sim_{tag}_{index}_setup");
    let mut setup = AgentReport {
        failures: 0,
        retries: 0,
        last_failure: None,
        acks_ms: Vec::new(),
        commits_ms: Vec::new(),
        ..report.clone()
    };
    let added = commit(
        &mut client,
        &mut setup,
        &mut expect,
        |expect| {
            write_args(
                &script,
                &agent,
                expect,
                &setup_id,
                insert.clone(),
                "Adding a button",
            )
        },
        &agent.artboard,
    )
    .await?;
    if added.is_none() {
        return Err(SimError(format!(
            "{} couldn't add its button: {}",
            agent.client_name,
            setup.last_failure.unwrap_or_default()
        )));
    }

    let mut written = 0u64;
    while Instant::now() < deadline && script.max_writes.is_none_or(|max| written < max) {
        written += 1;
        let operation_id = format!("op_sim_{tag}_{index}_{written}");
        let op = json!({
            "op": "setInstance",
            "nodeId": node,
            "props": { "label": format!("Label {written}") },
        });
        let acked = commit(
            &mut client,
            &mut report,
            &mut expect,
            |expect| {
                write_args(
                    &script,
                    &agent,
                    expect,
                    &operation_id,
                    op.clone(),
                    "Relabeling",
                )
            },
            &agent.artboard,
        )
        .await?;
        if let Some(committed) = acked {
            report.acks_ms.push(committed.ack);
            report.commits_ms.push(committed.total);
        }
        if script.pause_ms > 0 {
            tokio::time::sleep(Duration::from_millis(script.pause_ms)).await;
        }
    }
    Ok(report)
}

/// Runs every agent of `script` at once against the runtime at `addr`.
pub async fn run(addr: SocketAddr, token: &str, script: &Script) -> Result<Report> {
    let started = Instant::now();
    let deadline = started + Duration::from_secs(script.duration_secs);
    let tasks: Vec<_> = (0..script.agents.len())
        .map(|index| {
            tokio::spawn(run_agent(
                addr,
                token.to_string(),
                script.clone(),
                index,
                deadline,
            ))
        })
        .collect();
    let mut agents = Vec::new();
    for task in tasks {
        let report = task
            .await
            .map_err(|err| SimError(format!("An agent stopped unexpectedly: {err}.")))??;
        agents.push(report);
    }
    Ok(Report {
        name: script.name.clone(),
        note: script.note.clone(),
        elapsed: started.elapsed(),
        agents,
    })
}
