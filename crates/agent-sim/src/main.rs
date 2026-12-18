//! `delight-agent-sim SCRIPT.toml [--url http://127.0.0.1:7410] [--token T]
//! [--json]`: runs the script's agents against a running runtime and prints
//! write acknowledgement times.

use delight_agent_sim::{http, mcp, run, script::Script};
use std::{path::PathBuf, process::ExitCode};

const USAGE: &str =
    "Usage: delight-agent-sim SCRIPT.toml [--url http://127.0.0.1:7410] [--token TOKEN] [--json]

Runs the script's agents against a running Delight runtime and prints how long
each write took to be acknowledged. The token comes from --token, then
DELIGHT_TOKEN, then a new pairing through the runtime's own API.

`delight-agent-sim trace --help` shows the load harness's commands.
";

fn main() -> ExitCode {
    let all: Vec<String> = std::env::args().skip(1).collect();
    if all.first().is_some_and(|first| first == "trace") {
        return delight_agent_sim::trace::cli::main(&all[1..]);
    }
    let mut script = None;
    let mut url = std::env::var("DELIGHT_URL").unwrap_or_else(|_| "http://127.0.0.1:7410".into());
    let mut token = std::env::var("DELIGHT_TOKEN").ok();
    let mut as_json = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--url" => url = args.next().unwrap_or_default(),
            "--token" => token = args.next(),
            "--json" => as_json = true,
            "-h" | "--help" => {
                print!("{USAGE}");
                return ExitCode::SUCCESS;
            }
            _ if script.is_none() && !arg.starts_with("--") => script = Some(PathBuf::from(arg)),
            _ => {
                eprintln!("Unknown argument `{arg}`.\n\n{USAGE}");
                return ExitCode::from(2);
            }
        }
    }
    let Some(script) = script else {
        eprint!("{USAGE}");
        return ExitCode::from(2);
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
    let outcome = runtime.block_on(async move {
        let script = Script::load(&script)?;
        let addr = http::parse_url(&url)?;
        let token = mcp::token(addr, token).await?;
        eprintln!(
            "Running {} with {} agents for up to {} s against {url}",
            script.name,
            script.agents.len(),
            script.duration_secs
        );
        run::run(addr, &token, &script).await
    });
    match outcome {
        Ok(report) => {
            if as_json {
                println!("{}", report.json());
            } else {
                print!("{}", report.text());
                println!("{}", report.json());
            }
            if report.committed() == 0 {
                eprintln!("No write was committed.");
                return ExitCode::FAILURE;
            }
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("{err}");
            ExitCode::FAILURE
        }
    }
}
