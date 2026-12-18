//! What makes Delight one program you download and run (W2-08).
//!
//! - [`start`]: the start screen's API: recent files, New, Open, Locate for a
//!   missing file, rename, duplicate, export a copy and close, with a
//!   compatibility message for a file from a newer version before anything
//!   writes to it.
//! - [`probe`]: reads a `.delight` file's header and project row read-only.
//! - [`cover`]: reads a project's cover artboard and its images read-only,
//!   for the previews on the projects home.
//! - [`recents`]: each person's recent files, in the data folder.
//! - [`duplicate`]: copies a project into a new file with its own ID.
//! - [`resources`]: cache caps across projects, idle project eviction and
//!   headless rendering off on a small host.
//! - [`health`]: `delight health`, the container's health check.
//!
//! The compiled editor is embedded by `build.rs` and [`crate::editor`]; the
//! options for the projects folder and the addresses printed at start are in
//! [`crate::config`] and `main.rs`.

pub mod cover;
pub mod duplicate;
pub mod health;
pub mod probe;
pub mod recents;
pub mod resources;
pub mod start;

#[cfg(test)]
mod start_tests;

use crate::config::{self, Command};
use std::process::ExitCode;

/// Help for the commands this module adds, printed after the main help.
pub const HELP: &str = "\
More commands:
  delight projects [--projects DIR] [--json]
                                     List the project files and whether this build opens them
  delight health [--addr HOST:PORT]  Exit 0 when the server at the address answers (for containers)
";

/// Runs `delight health` and `delight projects`. `None` for any other command,
/// which `config::parse` then handles.
pub fn run(args: &[String], env: &dyn Fn(&str) -> Option<String>) -> Option<ExitCode> {
    let (command, rest) = args.split_first()?;
    match command.as_str() {
        "health" => Some(health_command(rest, env)),
        "projects" => Some(projects_command(rest, env)),
        _ => None,
    }
}

/// Reads the shared options (`--addr`, `--projects` and the `DELIGHT_*`
/// variables) for a client command. These commands never listen, so the
/// listener checks `serve` runs (remote access needs HTTPS) don't apply: the
/// options are parsed the way `delight agents` parses them, which skips those
/// checks. A container that runs `serve --insecure-http` still gets a working
/// health check.
fn config_from(
    rest: &[String],
    env: &dyn Fn(&str) -> Option<String>,
) -> Result<config::Config, String> {
    let args = std::iter::once("agents".to_string()).chain(rest.iter().cloned());
    match config::parse(args, env)? {
        Command::ListAgents(config) => Ok(config),
        _ => Err("This command takes options only, such as --addr or --projects.".into()),
    }
}

fn health_command(rest: &[String], env: &dyn Fn(&str) -> Option<String>) -> ExitCode {
    let config = match config_from(rest, env) {
        Ok(config) => config,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    match health::check(config.addr) {
        Ok(()) => {
            println!("ok");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn projects_command(rest: &[String], env: &dyn Fn(&str) -> Option<String>) -> ExitCode {
    let json = rest.iter().any(|a| a == "--json");
    let rest: Vec<String> = rest.iter().filter(|a| *a != "--json").cloned().collect();
    let config = match config_from(&rest, env) {
        Ok(config) => config,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    let files = match probe::scan(&config.projects_dir) {
        Ok(files) => files,
        Err(err) => {
            eprintln!(
                "Couldn't read the projects folder {}: {err}",
                config.projects_dir.display()
            );
            return ExitCode::FAILURE;
        }
    };
    if json {
        match serde_json::to_string_pretty(&files) {
            Ok(text) => println!("{text}"),
            Err(err) => {
                eprintln!("{err}");
                return ExitCode::FAILURE;
            }
        }
        return ExitCode::SUCCESS;
    }
    if files.is_empty() {
        println!(
            "No project files in {}. Start Delight and press New, or copy a .delight file there.",
            config.projects_dir.display()
        );
        return ExitCode::SUCCESS;
    }
    println!("Projects in {}:", config.projects_dir.display());
    for file in files {
        let name = file.name.as_deref().unwrap_or("");
        let status = match file.status {
            probe::FileStatus::Ready => "ready".to_owned(),
            _ => file
                .message
                .clone()
                .unwrap_or_else(|| "can't be opened".into()),
        };
        println!("  {}  {name}  {status}", file.file_name);
    }
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_env(_: &str) -> Option<String> {
        None
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn leaves_other_commands_to_the_main_parser() {
        assert!(run(&args(&[]), &no_env).is_none());
        assert!(run(&args(&["serve", "--projects", "/tmp"]), &no_env).is_none());
        assert!(run(&args(&["pair", "--name", "X"]), &no_env).is_none());
    }

    #[test]
    fn health_fails_when_nothing_listens() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        drop(listener);
        let code = run(&args(&["health", "--addr", &addr]), &no_env).unwrap();
        assert_eq!(format!("{code:?}"), format!("{:?}", ExitCode::FAILURE));
    }

    #[test]
    fn health_skips_the_listener_checks_serve_runs() {
        // The container sets DELIGHT_REMOTE=1 with no HTTPS URL; `serve` needs
        // --insecure-http then, but the health check must still connect.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        drop(listener);
        let remote = |key: &str| (key == "DELIGHT_REMOTE").then(|| "1".to_string());
        let code = run(&args(&["health", "--addr", &addr]), &remote).unwrap();
        assert_eq!(format!("{code:?}"), format!("{:?}", ExitCode::FAILURE));
    }

    #[test]
    fn projects_fails_when_the_folder_cant_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("not-a-folder");
        std::fs::write(&file, b"x").unwrap();
        let path = file.to_str().unwrap().to_owned();
        let code = run(&args(&["projects", "--projects", &path]), &no_env).unwrap();
        assert_eq!(format!("{code:?}"), format!("{:?}", ExitCode::FAILURE));
    }

    #[test]
    fn lists_projects() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_str().unwrap().to_owned();
        let code = run(&args(&["projects", "--projects", &path, "--json"]), &no_env).unwrap();
        assert_eq!(format!("{code:?}"), format!("{:?}", ExitCode::SUCCESS));
    }
}
