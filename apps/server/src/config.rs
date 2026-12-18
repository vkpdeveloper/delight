//! Command line and environment configuration.

use delight_auth::Permissions;
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    time::Duration,
};

pub const DEFAULT_PORT: u16 = 7410;
/// Where `bun run dev` serves the editor (Vite's dev server).
pub const DEV_EDITOR: &str = "http://localhost:5173";

pub const HELP: &str = "\
Delight: a self-hosted design canvas for people and coding agents.

Usage:
  delight [serve] [options]          Start the server
  delight pair --name NAME [options] Pair an agent and print its token once
  delight agents [list]              List paired agents
  delight agents revoke ID           Revoke an agent's token
  delight signin-link [--permissions LIST]
                                     Print a one-time sign-in link (remote access)
  delight --version | --help

Options:
  --projects DIR          Folder holding .delight files (DELIGHT_PROJECTS, default ~/Delight)
  --addr HOST:PORT        Address to listen on (DELIGHT_ADDR, default 127.0.0.1:7410)
  --remote                Allow access from other machines (DELIGHT_REMOTE=1). Needs HTTPS in
                          front and an https:// --public-url, or --insecure-http.
  --insecure-http         Allow remote access over plain HTTP, on a network you trust
                          (DELIGHT_INSECURE_HTTP=1)
  --public-url URL        The address people and agents use, such as https://delight.example.com
                          (DELIGHT_PUBLIC_URL)
  --allowed-host HOST     Accept another host name, repeatable (DELIGHT_ALLOWED_HOSTS, comma separated)
  --allowed-origin ORIGIN Accept browser requests from another origin, repeatable
                          (DELIGHT_ALLOWED_ORIGINS, comma separated)
  --data-dir DIR          Where agent credentials and sign-in links live (DELIGHT_DATA_DIR)
  --require-signin        Ask people to sign in even on this computer (DELIGHT_REQUIRE_SIGNIN=1)
  --dev                   Work with the editor's Vite dev server at localhost:5173: accept
                          its requests and send people there for the editor
  --max-open-projects N   Projects kept open at once (default 32)
  --idle-timeout SECS     Close a project after this long with nobody using it (default 600)
  --cache-mib N           Memory budget for open projects (default 256)

Pair options:
  --name NAME             How the agent appears in the editor
  --project FILE          Limit the token to one project file, repeatable
  --permissions LIST      What the token (or sign-in link) may do: read, subscribe, write,
                          export, inspect, restore. Comma separated; `all` (the default),
                          `read-only`, and `-name` to leave one out, as in `all,-restore`
  --json                  Print the result as JSON

Logs: set DELIGHT_LOG, for example DELIGHT_LOG=debug.
";

#[derive(Debug, Clone)]
pub struct Limits {
    pub max_open_projects: usize,
    pub idle_timeout: Duration,
    pub cache_budget_bytes: usize,
    pub queue_depth: usize,
    pub per_caller_queue: usize,
    pub event_buffer: usize,
    pub max_request_bytes: usize,
    pub max_ws_message_bytes: usize,
    pub max_result_bytes: usize,
    pub max_mcp_sessions: usize,
    pub mcp_session_idle: Duration,
    pub max_viewers: usize,
    pub max_calls_per_connection: usize,
    pub agent_presence_ttl: Duration,
    /// How long one message to an editor may wait on a full socket before the
    /// connection is dropped.
    pub ws_send_timeout: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_open_projects: 32,
            idle_timeout: Duration::from_secs(600),
            cache_budget_bytes: 256 * 1024 * 1024,
            queue_depth: 256,
            per_caller_queue: 32,
            event_buffer: 1024,
            max_request_bytes: 4 * 1024 * 1024,
            max_ws_message_bytes: 4 * 1024 * 1024,
            max_result_bytes: 2 * 1024 * 1024,
            max_mcp_sessions: 1024,
            mcp_session_idle: Duration::from_secs(60 * 60),
            max_viewers: 256,
            max_calls_per_connection: 16,
            agent_presence_ttl: Duration::from_secs(45),
            ws_send_timeout: Duration::from_secs(10),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    pub addr: SocketAddr,
    pub projects_dir: PathBuf,
    pub data_dir: PathBuf,
    pub remote: bool,
    pub public_url: Option<String>,
    pub allowed_hosts: Vec<String>,
    pub allowed_origins: Vec<String>,
    pub require_signin: bool,
    /// Remote access over plain HTTP was allowed on purpose.
    pub insecure_http: bool,
    /// The editor's Vite dev server, set by `--dev`. Pages people open here
    /// go there instead, so they always see the editor's current code and
    /// never an old build left in `apps/editor/dist`.
    pub dev_editor: Option<String>,
    pub person_name: String,
    pub limits: Limits,
}

#[derive(Debug)]
pub enum Command {
    Serve(Config),
    Pair {
        config: Config,
        name: String,
        projects: Vec<String>,
        permissions: Permissions,
        json: bool,
    },
    ListAgents(Config),
    RevokeAgent(Config, String),
    SigninLink(Config, Permissions),
    Help,
    Version,
}

impl Config {
    /// A loopback configuration on a random port, used by tests and tools.
    pub fn local(projects_dir: PathBuf, data_dir: PathBuf) -> Self {
        Self {
            addr: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0),
            projects_dir,
            data_dir,
            remote: false,
            public_url: None,
            allowed_hosts: Vec::new(),
            allowed_origins: Vec::new(),
            require_signin: false,
            insecure_http: false,
            dev_editor: None,
            person_name: "You".into(),
            limits: Limits::default(),
        }
    }

    /// The base address that people and agents use, without a trailing slash.
    pub fn base_url(&self) -> String {
        if let Some(url) = &self.public_url {
            return url.trim_end_matches('/').to_string();
        }
        let addr = if self.addr.ip().is_unspecified() {
            SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), self.addr.port())
        } else {
            self.addr
        };
        format!("http://{addr}")
    }

    pub fn editor_url(&self) -> String {
        match &self.dev_editor {
            Some(dev) => format!("{}/", dev.trim_end_matches('/')),
            None => format!("{}/", self.base_url()),
        }
    }

    pub fn mcp_url(&self) -> String {
        format!("{}/mcp", self.base_url())
    }

    pub fn agents_path(&self) -> PathBuf {
        self.data_dir.join("agents.json")
    }

    pub fn signin_links_path(&self) -> PathBuf {
        self.data_dir.join("signin-links.json")
    }

    pub fn secure_cookies(&self) -> bool {
        delight_auth::remote::secure_cookies(self.public_url.as_deref())
    }

    /// Loopback unless `--remote`, and remote access only behind HTTPS
    /// unless `--insecure-http`.
    pub fn validate(&self) -> Result<(), String> {
        delight_auth::remote::check_listen(delight_auth::remote::Listen {
            ip: self.addr.ip(),
            remote: self.remote,
            public_url: self.public_url.as_deref(),
            insecure_http: self.insecure_http,
        })
    }
}

fn home_dir(env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    env("HOME")
        .or_else(|| env("USERPROFILE"))
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
}

fn default_projects_dir(env: &dyn Fn(&str) -> Option<String>) -> PathBuf {
    home_dir(env).map_or_else(|| PathBuf::from("Delight"), |home| home.join("Delight"))
}

fn default_data_dir(env: &dyn Fn(&str) -> Option<String>) -> PathBuf {
    let home = home_dir(env);
    if cfg!(target_os = "macos") {
        if let Some(home) = home {
            return home.join("Library/Application Support/Delight");
        }
    } else if cfg!(windows) {
        if let Some(appdata) = env("APPDATA").filter(|v| !v.is_empty()) {
            return PathBuf::from(appdata).join("Delight");
        }
    } else if let Some(xdg) = env("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(xdg).join("delight");
    } else if let Some(home) = home {
        return home.join(".local/share/delight");
    }
    PathBuf::from(".delight-data")
}

pub fn parse_addr(value: &str) -> Result<SocketAddr, String> {
    let value = value.trim();
    if let Ok(addr) = value.parse::<SocketAddr>() {
        return Ok(addr);
    }
    if let Ok(port) = value.trim_start_matches(':').parse::<u16>() {
        return Ok(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port));
    }
    if let Some(port) = value.strip_prefix("localhost:")
        && let Ok(port) = port.parse::<u16>()
    {
        return Ok(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port));
    }
    Err(format!(
        "\"{value}\" isn't an address. Use HOST:PORT, such as 127.0.0.1:{DEFAULT_PORT}."
    ))
}

fn truthy(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .collect()
}

fn parse_number<T: std::str::FromStr>(flag: &str, value: &str) -> Result<T, String> {
    value
        .trim()
        .parse()
        .map_err(|_| format!("{flag} needs a number, got \"{value}\""))
}

fn take_value(
    flag: &str,
    inline: &mut Option<String>,
    args: &mut dyn Iterator<Item = String>,
) -> Result<String, String> {
    inline
        .take()
        .or_else(|| args.next())
        .ok_or_else(|| format!("{flag} needs a value"))
}

/// Parses the command line. `env` reads environment variables, so tests can pass their own.
pub fn parse(
    args: impl IntoIterator<Item = String>,
    env: &dyn Fn(&str) -> Option<String>,
) -> Result<Command, String> {
    let addr = match env("DELIGHT_ADDR").filter(|v| !v.is_empty()) {
        Some(value) => parse_addr(&value)?,
        None => SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), DEFAULT_PORT),
    };
    let mut config = Config {
        addr,
        projects_dir: env("DELIGHT_PROJECTS")
            .filter(|v| !v.is_empty())
            .map_or_else(|| default_projects_dir(env), PathBuf::from),
        data_dir: env("DELIGHT_DATA_DIR")
            .filter(|v| !v.is_empty())
            .map_or_else(|| default_data_dir(env), PathBuf::from),
        remote: env("DELIGHT_REMOTE").is_some_and(|v| truthy(&v)),
        public_url: env("DELIGHT_PUBLIC_URL").filter(|v| !v.is_empty()),
        allowed_hosts: env("DELIGHT_ALLOWED_HOSTS")
            .map(|v| list(&v))
            .unwrap_or_default(),
        allowed_origins: env("DELIGHT_ALLOWED_ORIGINS")
            .map(|v| list(&v))
            .unwrap_or_default(),
        require_signin: env("DELIGHT_REQUIRE_SIGNIN").is_some_and(|v| truthy(&v)),
        insecure_http: env("DELIGHT_INSECURE_HTTP").is_some_and(|v| truthy(&v)),
        dev_editor: None,
        person_name: env("USER")
            .or_else(|| env("USERNAME"))
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "You".into()),
        limits: Limits::default(),
    };

    let mut positional = Vec::new();
    let mut name = None;
    let mut projects = Vec::new();
    let mut permissions = Permissions::all();
    let mut json = false;
    let mut help = false;
    let mut version = false;
    let mut args = args.into_iter();

    while let Some(arg) = args.next() {
        let (flag, mut inline) = match arg.split_once('=') {
            Some((flag, value)) if arg.starts_with("--") => {
                (flag.to_string(), Some(value.to_string()))
            }
            _ => (arg.clone(), None),
        };
        match flag.as_str() {
            "-h" | "--help" => help = true,
            "-V" | "--version" => version = true,
            "--remote" => config.remote = true,
            "--require-signin" => config.require_signin = true,
            "--insecure-http" => config.insecure_http = true,
            "--json" => json = true,
            "--dev" => {
                for origin in [DEV_EDITOR, "http://127.0.0.1:5173"] {
                    config.allowed_origins.push(origin.into());
                }
                config.dev_editor = Some(DEV_EDITOR.into());
            }
            "--projects" => {
                config.projects_dir = PathBuf::from(take_value(&flag, &mut inline, &mut args)?)
            }
            "--data-dir" => {
                config.data_dir = PathBuf::from(take_value(&flag, &mut inline, &mut args)?)
            }
            "--addr" => config.addr = parse_addr(&take_value(&flag, &mut inline, &mut args)?)?,
            "--public-url" => config.public_url = Some(take_value(&flag, &mut inline, &mut args)?),
            "--allowed-host" => {
                let value = take_value(&flag, &mut inline, &mut args)?;
                config.allowed_hosts.extend(list(&value));
            }
            "--allowed-origin" => {
                let value = take_value(&flag, &mut inline, &mut args)?;
                config.allowed_origins.extend(list(&value));
            }
            "--max-open-projects" => {
                let value = take_value(&flag, &mut inline, &mut args)?;
                config.limits.max_open_projects = parse_number::<usize>(&flag, &value)?.max(1);
            }
            "--idle-timeout" => {
                let value = take_value(&flag, &mut inline, &mut args)?;
                config.limits.idle_timeout = Duration::from_secs(parse_number(&flag, &value)?);
            }
            "--cache-mib" => {
                let value = take_value(&flag, &mut inline, &mut args)?;
                let mib = parse_number::<usize>(&flag, &value)?;
                // At least one project has to fit its minimum page cache.
                if mib == 0 {
                    return Err(format!("{flag} needs at least 1, got 0"));
                }
                config.limits.cache_budget_bytes = mib.saturating_mul(1024 * 1024);
            }
            "--name" => name = Some(take_value(&flag, &mut inline, &mut args)?),
            "--project" => projects.push(take_value(&flag, &mut inline, &mut args)?),
            "--permissions" => {
                permissions = Permissions::parse(&take_value(&flag, &mut inline, &mut args)?)?;
            }
            other if other.starts_with('-') => return Err(format!("Unknown option {other}")),
            _ => positional.push(arg),
        }
    }

    if help {
        return Ok(Command::Help);
    }
    if version {
        return Ok(Command::Version);
    }

    let positional: Vec<&str> = positional.iter().map(String::as_str).collect();
    let command = match positional.as_slice() {
        [] | ["serve"] => {
            config.validate()?;
            Command::Serve(config)
        }
        ["pair"] => Command::Pair {
            config,
            name: name.ok_or("pair needs --name, for example --name \"Claude Code\"")?,
            projects,
            permissions,
            json,
        },
        ["agents"] | ["agents", "list"] => Command::ListAgents(config),
        ["agents", "revoke", id] => Command::RevokeAgent(config, (*id).to_string()),
        ["signin-link"] => Command::SigninLink(config, permissions),
        ["help"] => Command::Help,
        other => return Err(format!("Unknown command: {}", other.join(" "))),
    };
    Ok(command)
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
    fn defaults_to_loopback_serve() {
        let Command::Serve(config) = parse(args(&[]), &no_env).unwrap() else {
            panic!("expected serve");
        };
        assert_eq!(config.addr.to_string(), "127.0.0.1:7410");
        assert!(!config.remote);
        assert_eq!(config.mcp_url(), "http://127.0.0.1:7410/mcp");
    }

    #[test]
    fn dev_sends_people_to_the_vite_editor() {
        let Command::Serve(config) = parse(args(&["--dev"]), &no_env).unwrap() else {
            panic!("expected serve");
        };
        assert_eq!(config.dev_editor.as_deref(), Some("http://localhost:5173"));
        assert_eq!(config.editor_url(), "http://localhost:5173/");
        assert_eq!(config.mcp_url(), "http://127.0.0.1:7410/mcp");
        assert!(
            config
                .allowed_origins
                .iter()
                .any(|o| o == "http://localhost:5173")
        );
        let Command::Serve(config) = parse(args(&[]), &no_env).unwrap() else {
            panic!("expected serve");
        };
        assert_eq!(config.dev_editor, None);
        assert_eq!(config.editor_url(), "http://127.0.0.1:7410/");
    }

    #[test]
    fn refuses_a_zero_cache_budget() {
        let err = parse(args(&["--cache-mib", "0"]), &no_env).unwrap_err();
        assert!(err.contains("--cache-mib"), "{err}");
        let Command::Serve(config) = parse(args(&["--cache-mib", "1"]), &no_env).unwrap() else {
            panic!("expected serve");
        };
        assert_eq!(config.limits.cache_budget_bytes, 1024 * 1024);
    }

    #[test]
    fn refuses_public_address_without_remote() {
        let err = parse(args(&["--addr", "0.0.0.0:7410"]), &no_env).unwrap_err();
        assert!(err.contains("--remote"), "{err}");
        let err = parse(args(&["--addr=0.0.0.0:7410", "--remote"]), &no_env).unwrap_err();
        assert!(err.contains("HTTPS"), "{err}");
        let Command::Serve(config) = parse(
            args(&["--addr=0.0.0.0:7410", "--remote", "--insecure-http"]),
            &no_env,
        )
        .unwrap() else {
            panic!("expected serve");
        };
        assert!(config.remote && config.insecure_http);
        assert_eq!(config.base_url(), "http://127.0.0.1:7410");
        let Command::Serve(config) = parse(
            args(&[
                "--addr=0.0.0.0:7410",
                "--remote",
                "--public-url",
                "https://delight.example.com",
            ]),
            &no_env,
        )
        .unwrap() else {
            panic!("expected serve");
        };
        assert!(config.secure_cookies());
    }

    #[test]
    fn reads_environment() {
        let env = |key: &str| match key {
            "DELIGHT_ADDR" => Some("127.0.0.1:9000".to_string()),
            "DELIGHT_PROJECTS" => Some("/tmp/projects".to_string()),
            "DELIGHT_ALLOWED_HOSTS" => Some("a.local, b.local".to_string()),
            _ => None,
        };
        let Command::Serve(config) = parse(args(&["serve"]), &env).unwrap() else {
            panic!("expected serve");
        };
        assert_eq!(config.addr.port(), 9000);
        assert_eq!(config.projects_dir, PathBuf::from("/tmp/projects"));
        assert_eq!(config.allowed_hosts, vec!["a.local", "b.local"]);
    }

    #[test]
    fn parses_pair_and_agents() {
        let Command::Pair {
            name,
            projects,
            json,
            ..
        } = parse(
            args(&[
                "pair",
                "--name",
                "Claude Code",
                "--project",
                "Atom.delight",
                "--json",
            ]),
            &no_env,
        )
        .unwrap()
        else {
            panic!("expected pair");
        };
        assert_eq!(name, "Claude Code");
        assert_eq!(projects, vec!["Atom.delight"]);
        assert!(json);
        assert!(matches!(
            parse(args(&["agents", "revoke", "agt_1"]), &no_env).unwrap(),
            Command::RevokeAgent(_, id) if id == "agt_1"
        ));
        assert!(parse(args(&["pair"]), &no_env).is_err());
        let Command::Pair { permissions, .. } = parse(
            args(&["pair", "--name", "Reader", "--permissions", "all,-restore"]),
            &no_env,
        )
        .unwrap() else {
            panic!("expected pair");
        };
        assert!(!permissions.contains(delight_auth::Permission::Restore));
        assert!(permissions.contains(delight_auth::Permission::Write));
        assert!(matches!(
            parse(args(&["signin-link", "--permissions=read-only"]), &no_env).unwrap(),
            Command::SigninLink(_, p) if p == Permissions::read_only()
        ));
        assert!(
            parse(
                args(&["pair", "--name", "X", "--permissions", "teleport"]),
                &no_env
            )
            .is_err()
        );
        assert!(parse(args(&["--bogus"]), &no_env).is_err());
    }

    #[test]
    fn parses_short_addresses() {
        assert_eq!(parse_addr("8080").unwrap().to_string(), "127.0.0.1:8080");
        assert_eq!(
            parse_addr("localhost:8080").unwrap().to_string(),
            "127.0.0.1:8080"
        );
        assert_eq!(parse_addr("[::1]:8080").unwrap().to_string(), "[::1]:8080");
        assert!(parse_addr("nope").is_err());
    }
}
