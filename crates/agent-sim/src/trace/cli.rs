//! `delight-agent-sim trace ...`: the load harness's commands, used by
//! `perf/load/run.sh`.

use super::{
    conn::Server,
    dataset::{Dataset, write_json},
    driver, integrity, ledger, live,
    profile::{Profile, RunLength},
    store, summary,
};
use crate::{Result, SimError, http, mcp};
use std::{path::PathBuf, process::ExitCode};

pub const USAGE: &str = "Usage:
  delight-agent-sim trace run --profile FILE --out DIR [--warmup MIN] [--minutes MIN]
                              [--url URL] [--token TOKEN] [--cookie COOKIE]
                              [--insecure-remote]
  delight-agent-sim trace verify --out DIR --label LABEL (--store PROJECTS_DIR | --url URL)
                              [--token TOKEN] [--cookie COOKIE] [--insecure-remote]
  delight-agent-sim trace summary --profile FILE --out DIR

run      seeds the profile's projects, runs the section 6 trace and writes
         trace.json, dataset.json and the ledger acks.jsonl to DIR.
verify   compares every acknowledged write and checkpoint in DIR/acks.jsonl
         with the stopped server's project files (--store) or with a running
         server (--url), and writes integrity-LABEL.json. Exits 1 if any
         acknowledged write was lost or silently overwritten.
summary  writes DIR/summary.md and DIR/summary.json.

The token and cookie travel over plain HTTP, so a --url that isn't this
machine is refused unless --insecure-remote says the network is trusted.
";

#[derive(Default)]
struct Args {
    profile: Option<PathBuf>,
    out: Option<PathBuf>,
    warmup: Option<f64>,
    minutes: Option<f64>,
    url: Option<String>,
    token: Option<String>,
    cookie: Option<String>,
    label: Option<String>,
    store: Option<PathBuf>,
    insecure_remote: bool,
}

fn parse(rest: &[String]) -> std::result::Result<Args, String> {
    let mut args = Args::default();
    let mut it = rest.iter();
    while let Some(arg) = it.next() {
        let mut value = || {
            it.next()
                .cloned()
                .ok_or_else(|| format!("{arg} needs a value."))
        };
        match arg.as_str() {
            "--profile" => args.profile = Some(value()?.into()),
            "--out" => args.out = Some(value()?.into()),
            "--warmup" => {
                args.warmup = Some(value()?.parse().map_err(|_| "--warmup takes minutes.")?);
            }
            "--minutes" => {
                args.minutes = Some(value()?.parse().map_err(|_| "--minutes takes minutes.")?);
            }
            "--url" => args.url = Some(value()?),
            "--token" => args.token = Some(value()?),
            "--cookie" => args.cookie = Some(value()?),
            "--label" => args.label = Some(value()?),
            "--store" => args.store = Some(value()?.into()),
            "--insecure-remote" => args.insecure_remote = true,
            other => return Err(format!("Unknown argument `{other}`.")),
        }
    }
    Ok(args)
}

async fn server(args: &Args) -> Result<Server> {
    let url = args
        .url
        .clone()
        .or_else(|| std::env::var("DELIGHT_URL").ok())
        .unwrap_or_else(|| "http://127.0.0.1:7410".into());
    let addr = http::parse_url(&url)?;
    if !addr.ip().is_loopback() && !args.insecure_remote {
        return Err(SimError(format!(
            "{url} isn't on this machine, and the harness sends its token and cookie \
             over plain HTTP. Pass --insecure-remote only on a network you trust."
        )));
    }
    let token = mcp::token(
        addr,
        args.token
            .clone()
            .or_else(|| std::env::var("DELIGHT_TOKEN").ok()),
    )
    .await?;
    let cookie = args
        .cookie
        .clone()
        .or_else(|| std::env::var("DELIGHT_COOKIE").ok())
        .filter(|c| !c.trim().is_empty());
    Ok(Server {
        url,
        addr,
        token,
        cookie,
    })
}

fn required<T: Clone>(value: &Option<T>, name: &str) -> Result<T> {
    value
        .clone()
        .ok_or_else(|| SimError(format!("{name} is required.\n\n{USAGE}")))
}

async fn run(args: Args) -> Result<bool> {
    let profile = Profile::load(&required(&args.profile, "--profile")?)?;
    let out = required(&args.out, "--out")?;
    let length = RunLength {
        warmup_minutes: args.warmup.unwrap_or(profile.full_warmup_minutes),
        minutes: args.minutes.unwrap_or(profile.full_minutes),
    };
    length.validate()?;
    let server = server(&args).await?;
    driver::run(&server, &profile, length, &out).await?;
    Ok(true)
}

async fn verify(args: Args) -> Result<bool> {
    let out = required(&args.out, "--out")?;
    let label = required(&args.label, "--label")?;
    let acks = ledger::read(&out.join("acks.jsonl"))?;
    let stored = if let Some(projects) = &args.store {
        let dataset = Dataset::load(&out.join("dataset.json"))?;
        let (stored, files) = store::load(projects, &dataset, &acks)?;
        write_json(&out.join(format!("store-{label}.json")), &files)?;
        stored
    } else {
        live::load(&server(&args).await?, &acks).await?
    };
    let report = integrity::check(&label, &acks, &stored);
    write_json(&out.join(format!("integrity-{label}.json")), &report)?;
    eprintln!(
        "Integrity {label}: {} acknowledged writes, {} checkpoints, {} layers compared, \
         {} frames' child order compared; {} lost writes, {} lost checkpoints, \
         {} silent conflicts: {}",
        report.acknowledged_writes,
        report.acknowledged_checkpoints,
        report.nodes_checked,
        report.orders_checked,
        report.lost_writes,
        report.lost_checkpoints,
        report.silent_conflicts,
        if report.passed { "passed" } else { "FAILED" }
    );
    for problem in report.problems.iter().take(10) {
        eprintln!("  {problem}");
    }
    Ok(report.passed)
}

fn write_summary(args: Args) -> Result<bool> {
    let profile = Profile::load(&required(&args.profile, "--profile")?)?;
    let out = required(&args.out, "--out")?;
    summary::write(&out, &profile)?;
    Ok(true)
}

/// Runs `trace <command> ...`; `rest` is everything after `trace`.
pub fn main(rest: &[String]) -> ExitCode {
    let Some((command, rest)) = rest.split_first() else {
        eprint!("{USAGE}");
        return ExitCode::from(2);
    };
    if matches!(command.as_str(), "-h" | "--help") {
        print!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    let args = match parse(rest) {
        Ok(args) => args,
        Err(message) => {
            eprintln!("{message}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("Couldn't start: {err}");
            return ExitCode::FAILURE;
        }
    };
    let outcome = match command.as_str() {
        "run" => runtime.block_on(run(args)),
        "verify" => runtime.block_on(verify(args)),
        "summary" => write_summary(args),
        other => {
            eprintln!("Unknown trace command `{other}`.\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    match outcome {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(err) => {
            eprintln!("{err}");
            ExitCode::from(3)
        }
    }
}
