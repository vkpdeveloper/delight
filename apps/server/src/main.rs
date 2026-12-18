use delight_auth::Permissions;
use delight_server::{
    AppState,
    access::create_signin_link_with,
    agents::{AgentStore, connect_examples},
    config::{self, Command, Config},
};
use serde_json::json;
use std::process::ExitCode;
use tracing_subscriber::EnvFilter;

fn main() -> ExitCode {
    let filter = EnvFilter::try_from_env("DELIGHT_LOG").unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .init();

    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(code) = delight_server::cli::run(&args, &|key| std::env::var(key).ok()) {
        return code;
    }
    let command = match config::parse(std::env::args().skip(1), &|key| std::env::var(key).ok()) {
        Ok(command) => command,
        Err(message) => {
            eprintln!("{message}\n\nRun `delight --help` for the options.");
            return ExitCode::from(2);
        }
    };
    match command {
        Command::Help => {
            print!("{}", config::HELP);
            print!("\n{}", delight_server::cli::HELP);
            ExitCode::SUCCESS
        }
        Command::Version => {
            println!("delight {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        Command::Serve(config) => serve(config),
        Command::Pair {
            config,
            name,
            projects,
            permissions,
            json,
        } => pair(&config, &name, projects, permissions, json),
        Command::ListAgents(config) => {
            let agents = AgentStore::new(config.agents_path()).list();
            if agents.is_empty() {
                println!(
                    "No agents are paired. Pair one with: delight pair --name \"Claude Code\""
                );
            }
            for agent in agents {
                let state = if agent.revoked_at.is_some() {
                    "revoked"
                } else {
                    "active"
                };
                let scope = if agent.projects.is_empty() {
                    "all projects".to_string()
                } else {
                    agent.projects.join(", ")
                };
                let can = agent.permissions;
                println!("{}  {}  ({state}, {scope}, {can})", agent.id, agent.name);
            }
            ExitCode::SUCCESS
        }
        Command::RevokeAgent(config, id) => match AgentStore::new(config.agents_path()).revoke(&id)
        {
            Ok(agent) => {
                println!(
                    "Revoked {} ({}). Its token stops working right away.",
                    agent.name, agent.id
                );
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("{}", err.message());
                ExitCode::FAILURE
            }
        },
        Command::SigninLink(config, permissions) => {
            match create_signin_link_with(&config, permissions) {
                Ok(link) => {
                    println!("Open this link within 15 minutes to sign in. It works once:\n{link}");
                    ExitCode::SUCCESS
                }
                Err(err) => {
                    eprintln!("{}", err.message());
                    ExitCode::FAILURE
                }
            }
        }
    }
}

fn pair(
    config: &Config,
    name: &str,
    projects: Vec<String>,
    permissions: Permissions,
    as_json: bool,
) -> ExitCode {
    let store = AgentStore::new(config.agents_path());
    let paired = match store.pair_with(name, projects, permissions) {
        Ok(paired) => paired,
        Err(err) => {
            eprintln!("{}", err.message());
            return ExitCode::FAILURE;
        }
    };
    let mcp_url = config.mcp_url();
    if as_json {
        let out = json!({
            "agent": paired.agent.summary(),
            "token": paired.token,
            "mcpUrl": mcp_url,
            "connect": connect_examples(&mcp_url),
        });
        println!("{out}");
        return ExitCode::SUCCESS;
    }
    let examples = connect_examples(&mcp_url);
    println!(
        "Paired {} ({}), allowed: {}.",
        paired.agent.name, paired.agent.id, paired.agent.permissions
    );
    println!();
    println!("Token (shown once, Delight keeps only a hash):");
    println!("  {}", paired.token);
    println!();
    println!("MCP address: {mcp_url}");
    println!();
    println!("Put the token in DELIGHT_TOKEN, then connect. For Claude Code:");
    println!("  {}", examples["claude"].as_str().unwrap_or_default());
    println!();
    println!("For Codex, in ~/.codex/config.toml:");
    for line in examples["codex"].as_str().unwrap_or_default().lines() {
        println!("  {line}");
    }
    ExitCode::SUCCESS
}

fn serve(mut config: Config) -> ExitCode {
    if let Err(message) = config.validate() {
        eprintln!("{message}");
        return ExitCode::from(2);
    }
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
    runtime.block_on(async move {
        let listener = match tokio::net::TcpListener::bind(config.addr).await {
            Ok(listener) => listener,
            Err(err) => {
                eprintln!(
                    "Couldn't listen on {}: {err}. If another program uses the port, pass --addr 127.0.0.1:<port>.",
                    config.addr
                );
                return ExitCode::FAILURE;
            }
        };
        if let Ok(addr) = listener.local_addr() {
            config.addr = addr;
        }
        let state = match delight_server::app::state(config) {
            Ok(state) => state,
            Err(err) => {
                eprintln!("Couldn't use the projects folder: {err}");
                return ExitCode::FAILURE;
            }
        };
        banner(&state);
        match delight_server::serve(listener, state, shutdown_signal()).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("The server stopped: {err}");
                ExitCode::FAILURE
            }
        }
    })
}

fn banner(state: &AppState) {
    let config = &state.config;
    let access = if config.remote {
        format!(
            "remote, people sign in with `delight signin-link`{}",
            config
                .public_url
                .as_deref()
                .map(|u| format!(" at {u}"))
                .unwrap_or_default()
        )
    } else if config.require_signin {
        "this computer only, sign-in required".into()
    } else {
        "this computer only".into()
    };
    let agents = state.agents.active_count();
    let examples = connect_examples(&config.mcp_url());
    eprintln!();
    eprintln!("  Delight {}", env!("CARGO_PKG_VERSION"));
    eprintln!("  Editor    {}", config.editor_url());
    eprintln!("  MCP       {}", config.mcp_url());
    eprintln!("  Projects  {}", config.projects_dir.display());
    eprintln!("  Access    {access}");
    eprintln!("  Agents    {agents} paired");
    eprintln!(
        "  Memory    {}",
        delight_server::cli::resources::describe(config)
    );
    if !state.lifecycle.durable() {
        eprintln!(
            "  Backend   {}: changes are written to the projects folder a moment after each save",
            state.lifecycle.name()
        );
    }
    if !delight_server::editor::embedded() && config.dev_editor.is_none() {
        eprintln!("  Editor    not built into this binary yet; run `bun run build` in apps/editor");
    }
    eprintln!();
    if agents == 0 {
        eprintln!("  Pair an agent:  delight pair --name \"Claude Code\"");
    }
    eprintln!(
        "  Connect (reads the token from $DELIGHT_TOKEN):\n    {}",
        examples["claude"].as_str().unwrap_or_default()
    );
    eprintln!();
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {}
        () = terminate => {}
    }
    tracing::info!("shutting down");
}
