//! Write-acknowledgement latency under load, end to end over HTTP.
//!
//! Starts the runtime in this process with the in-memory stand-in engine, pairs
//! agents, and has each one send a stream of writes over MCP while editors
//! watch over WebSocket and one editor stops reading altogether. Two phases:
//! every agent on its own project, then every agent on one shared project.
//!
//! The mix is 70% property patches, 20% inserts of 10 to 50 nodes, and 10%
//! deletes or moves. It reports write latency as the agent sees it, the
//! server's own timing, how long patches take to reach editors, and memory.
//!
//! ```text
//! cargo run --release -p delight-server --example latency -- --agents 6 --seconds 20
//! ```
//!
//! Options: `--agents N` (6), `--seconds S` (20, split between the phases),
//! `--viewers N` (4), `--threads N` (async worker threads, default all cores;
//! use 1 to approximate a 1 vCPU server) and `--p95-ms N` (100). Exits non-zero
//! when the write p95 reaches the limit or any write fails.

#[path = "../tests/common/mod.rs"]
mod common;

use common::*;
use futures_util::StreamExt;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message;

struct Options {
    agents: usize,
    seconds: u64,
    viewers: usize,
    threads: Option<usize>,
    p95_ms: f64,
}

fn options() -> Options {
    let mut options = Options {
        agents: 6,
        seconds: 20,
        viewers: 4,
        threads: None,
        p95_ms: 100.0,
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        let value = args.get(i + 1).cloned().unwrap_or_default();
        let number = |what: &str| -> f64 {
            value.parse().unwrap_or_else(|_| {
                eprintln!("{what} needs a number");
                std::process::exit(2)
            })
        };
        match args[i].as_str() {
            "--agents" => options.agents = (number("--agents") as usize).max(1),
            "--seconds" => options.seconds = (number("--seconds") as u64).max(2),
            "--viewers" => options.viewers = number("--viewers") as usize,
            "--threads" => options.threads = Some((number("--threads") as usize).max(1)),
            "--p95-ms" => options.p95_ms = number("--p95-ms"),
            "-h" | "--help" => {
                println!(
                    "Usage: latency [--agents N] [--seconds S] [--viewers N] [--threads N] [--p95-ms N]"
                );
                std::process::exit(0);
            }
            other => {
                eprintln!("Unknown option {other}. Try --help.");
                std::process::exit(2);
            }
        }
        i += 2;
    }
    options
}

/// A small xorshift generator, so runs need no extra crates.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
}

#[derive(Default)]
struct Samples {
    write_us: Vec<u64>,
    delivery_us: Vec<u64>,
    errors: Vec<String>,
}

type Shared = Arc<Mutex<Samples>>;
type Sent = Arc<Mutex<HashMap<String, Instant>>>;

fn percentile(sorted: &[u64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1] as f64 / 1000.0
}

fn summary(values: &mut [u64]) -> (f64, f64, f64, f64) {
    values.sort_unstable();
    (
        percentile(values, 50.0),
        percentile(values, 95.0),
        percentile(values, 99.0),
        values.last().copied().unwrap_or(0) as f64 / 1000.0,
    )
}

fn node(rng: &mut Rng, agent: usize, n: u64) -> Value {
    let kind = if rng.below(3) == 0 { "text" } else { "frame" };
    let text = if kind == "text" {
        "Ship it with confidence"
    } else {
        ""
    };
    json!({
        "kind": kind,
        "name": format!("Agent {agent} node {n}"),
        "props": {
            "x": rng.below(1440), "y": rng.below(4000), "width": 40 + rng.below(600), "height": 20 + rng.below(400),
            "fill": format!("#{:06x}", rng.below(0xffffff)),
            "radius": rng.below(24),
            "text": text,
        }
    })
}

/// One agent writing to its own artboard until `stop` turns true.
#[allow(clippy::too_many_arguments)]
async fn agent(
    addr: std::net::SocketAddr,
    token: String,
    index: usize,
    project: String,
    artboard: String,
    mut revision: u64,
    stop: watch::Receiver<bool>,
    samples: Shared,
    sent: Sent,
) {
    let client = if index % 2 == 0 {
        "claude-code"
    } else {
        "codex-mcp-client"
    };
    let mut mcp = Mcp::connect(
        addr,
        &token,
        client,
        json!({ "model": "load-test", "reasoningEffort": "low" }),
    )
    .await;
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15 ^ ((index as u64 + 1) * 0x1000_0001));
    let mut nodes: Vec<String> = Vec::new();
    let mut counter = 0u64;
    let mut seq = 0u64;
    while !*stop.borrow() {
        let roll = rng.below(100);
        let insert = nodes.is_empty() || ((70..90).contains(&roll) && nodes.len() < 3000);
        let ops: Vec<Value> = if insert {
            let count = 10 + rng.below(41);
            (0..count)
                .map(|_| {
                    counter += 1;
                    json!({ "op": "insert", "parent": artboard, "node": node(&mut rng, index, counter) })
                })
                .collect()
        } else if roll < 90 {
            let id = &nodes[rng.below(nodes.len() as u64) as usize];
            vec![json!({ "op": "patch", "id": id, "props": {
                "x": rng.below(1440), "y": rng.below(4000), "fill": format!("#{:06x}", rng.below(0xffffff)),
            } })]
        } else if roll < 95 {
            let at = rng.below(nodes.len() as u64) as usize;
            let id = nodes.swap_remove(at);
            vec![json!({ "op": "delete", "id": id })]
        } else {
            let id = &nodes[rng.below(nodes.len() as u64) as usize];
            vec![json!({ "op": "move", "id": id, "parent": artboard, "index": 0 })]
        };
        seq += 1;
        let operation_id = format!("load-{index}-{seq}");
        let started = Instant::now();
        sent.lock().unwrap().insert(operation_id.clone(), started);
        let (failed, value) = mcp
            .call(
                "write",
                json!({
                    "project": project, "scope": format!("artboard:{artboard}"), "revision": revision,
                    "operationId": operation_id, "ops": ops,
                }),
            )
            .await;
        let elapsed = started.elapsed().as_micros() as u64;
        if failed {
            let code = value["error"]["code"]
                .as_str()
                .unwrap_or("unknown")
                .to_string();
            samples.lock().unwrap().errors.push(code);
            // Pick up the current revision and carry on.
            if let Some(current) = value["error"]["details"]["currentRevision"].as_u64() {
                revision = current;
            }
            continue;
        }
        samples.lock().unwrap().write_us.push(elapsed);
        revision = value["revision"].as_u64().unwrap_or(revision);
        if let Some(created) = value["created"].as_array() {
            nodes.extend(created.iter().filter_map(Value::as_str).map(str::to_string));
        }
    }
}

/// An editor that reads everything and times patch delivery.
async fn viewer(
    addr: std::net::SocketAddr,
    project: String,
    mut stop: watch::Receiver<bool>,
    samples: Shared,
    sent: Sent,
) {
    let mut ws = Ws::connect(addr, &format!("?project={project}")).await;
    loop {
        let message = tokio::select! {
            _ = stop.changed() => break,
            message = ws.socket.next() => message,
        };
        let text = match message {
            Some(Ok(Message::Text(text))) => text,
            Some(Ok(_)) => continue,
            Some(Err(_)) | None => break,
        };
        let arrived = Instant::now();
        let Ok(value) = serde_json::from_str::<Value>(text.as_str()) else {
            continue;
        };
        if value["type"] != "patch" {
            continue;
        }
        let Some(op) = value["operationId"].as_str() else {
            continue;
        };
        let started = sent.lock().unwrap().get(op).copied();
        if let Some(started) = started {
            samples
                .lock()
                .unwrap()
                .delivery_us
                .push((arrived - started).as_micros() as u64);
        }
    }
}

struct Report {
    name: &'static str,
    writes: usize,
    seconds: f64,
    write: (f64, f64, f64, f64),
    delivery: (f64, f64, f64, f64),
    server_p95: f64,
    open: usize,
    rss: Option<u64>,
    errors: Vec<String>,
}

async fn phase(options: &Options, shared_project: bool, seconds: u64) -> Report {
    let name = if shared_project {
        "one shared project"
    } else {
        "a project each"
    };
    let server = TestServer::start().await;
    let token = server.pair("Load");
    let mut setup = Mcp::connect(server.addr, &token, "setup", json!({})).await;
    let mut targets = Vec::new();
    if shared_project {
        let created = setup
            .ok(
                "project",
                json!({ "action": "create", "name": "Shared load" }),
            )
            .await;
        let project = created["project"]["id"].as_str().unwrap().to_string();
        let mut project_revision = 0;
        for i in 0..options.agents {
            let artboard = format!("ab_{i}");
            let out = setup
                .ok(
                    "write",
                    json!({
                        "project": project, "scope": "project", "revision": project_revision,
                        "operationId": format!("setup-{artboard}"),
                        "ops": [{ "op": "insert", "node": { "id": artboard, "kind": "artboard", "name": artboard } }],
                    }),
                )
                .await;
            project_revision = out["projectRevision"].as_u64().unwrap();
            targets.push((
                project.clone(),
                artboard,
                out["artboards"][0]["revision"].as_u64().unwrap(),
            ));
        }
    } else {
        for i in 0..options.agents {
            let artboard = format!("ab_{i}");
            let (project, revision) =
                project_with_artboard(&mut setup, &format!("Load {i}"), &artboard).await;
            targets.push((project, artboard, revision));
        }
    }

    let samples: Shared = Arc::default();
    let sent: Sent = Arc::default();
    let (stop, stopped) = watch::channel(false);
    let mut tasks = Vec::new();
    for i in 0..options.viewers {
        let project = targets[i % targets.len()].0.clone();
        tasks.push(tokio::spawn(viewer(
            server.addr,
            project,
            stopped.clone(),
            samples.clone(),
            sent.clone(),
        )));
    }
    // An editor that never reads. It must not slow anyone down.
    let stalled = Ws::connect(server.addr, &format!("?project={}", targets[0].0)).await;
    let started = Instant::now();
    for (i, (project, artboard, revision)) in targets.into_iter().enumerate() {
        tasks.push(tokio::spawn(agent(
            server.addr,
            token.clone(),
            i,
            project,
            artboard,
            revision,
            stopped.clone(),
            samples.clone(),
            sent.clone(),
        )));
    }
    tokio::time::sleep(Duration::from_secs(seconds)).await;
    let _ = stop.send(true);
    for task in tasks {
        let _ = tokio::time::timeout(Duration::from_secs(15), task).await;
    }
    let elapsed = started.elapsed().as_secs_f64();
    drop(stalled);

    let server_p95 = server.state.metrics.snapshot()["call.write"]["p95Ms"]
        .as_f64()
        .unwrap_or(0.0);
    let open = server.state.projects.open_handles().len();
    let rss = delight_server::metrics::resident_bytes();
    server.stop().await;
    let mut samples = samples.lock().unwrap();
    let writes = samples.write_us.len();
    Report {
        name,
        writes,
        seconds: elapsed,
        write: summary(&mut samples.write_us),
        delivery: summary(&mut samples.delivery_us),
        server_p95,
        open,
        rss,
        errors: std::mem::take(&mut samples.errors),
    }
}

fn mib(bytes: Option<u64>) -> String {
    bytes.map_or_else(
        || "unknown".into(),
        |b| format!("{:.1} MiB", b as f64 / 1024.0 / 1024.0),
    )
}

fn main() {
    let options = options();
    let mut runtime = tokio::runtime::Builder::new_multi_thread();
    if let Some(threads) = options.threads {
        runtime.worker_threads(threads);
    }
    let runtime = runtime.enable_all().build().expect("runtime");
    let failed = runtime.block_on(async {
        println!(
            "Delight write latency: {} agents, {} viewers plus one stalled viewer, {} s, \
             in-memory stand-in engine (not the SQLite engine yet)",
            options.agents, options.viewers, options.seconds,
        );
        let half = (options.seconds / 2).max(1);
        let mut reports = Vec::new();
        for shared in [false, true] {
            reports.push(phase(&options, shared, half).await);
        }

        let mut failed = false;
        for report in &reports {
            let (p50, p95, p99, max) = report.write;
            let (d50, d95, _, dmax) = report.delivery;
            println!();
            println!("Phase: {}", report.name);
            println!(
                "  writes: {} in {:.1} s ({:.0}/s)",
                report.writes,
                report.seconds,
                report.writes as f64 / report.seconds.max(0.001)
            );
            println!("  write ack ms (agent's view): p50 {p50:.2}  p95 {p95:.2}  p99 {p99:.2}  max {max:.2}");
            println!("  write ms (server's view): p95 {:.2}", report.server_p95);
            println!("  write to editor ms: p50 {d50:.2}  p95 {d95:.2}  max {dmax:.2}");
            println!("  open projects: {}", report.open);
            println!("  process memory (server and load generator together): {}", mib(report.rss));
            if !report.errors.is_empty() {
                let mut counts: HashMap<&str, usize> = HashMap::new();
                for code in &report.errors {
                    *counts.entry(code.as_str()).or_default() += 1;
                }
                println!("  failed writes: {counts:?}");
                failed = true;
            }
            if report.writes == 0 {
                println!("  no writes finished");
                failed = true;
            }
            if p95 >= options.p95_ms {
                println!("  write p95 {p95:.2} ms is over the {} ms limit", options.p95_ms);
                failed = true;
            }
        }
        println!();
        println!("{}", if failed { "FAIL" } else { "PASS" });
        failed
    });
    if failed {
        std::process::exit(1);
    }
}
