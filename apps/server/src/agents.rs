//! Paired agents and their credentials.
//!
//! Pairing creates a random token that is shown once. Only its SHA-256 is kept,
//! in `agents.json` in the data folder, readable only by this user. The server
//! re-reads the file when it changes, so `delight pair` and `delight agents
//! revoke` take effect without a restart. Every change holds a lock shared
//! with other Delight processes for its whole read, change and replace, so a
//! pairing can't bring back a token another process just revoked.

use crate::{
    error::{Error, ErrorCode, Result},
    util::{
        FileLock, FileStamp, clean_label, lock, new_id, now_unix, random_hex, read_with_stamp,
        sha256_hex, write_private,
    },
};
use delight_auth::Permissions;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};

pub const TOKEN_PREFIX: &str = "dlt_";
const TOKEN_HEX_LEN: usize = 64;
const RELOAD_EVERY: Duration = Duration::from_secs(1);
const MAX_AGENTS: usize = 1000;

/// Colors for agents and their cursors, chosen to read well on light and dark canvases.
pub const PALETTE: [&str; 8] = [
    "#E5484D", "#F76B15", "#30A46C", "#0090FF", "#12A594", "#D6409F", "#8E4EC6", "#FFB224",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub color: String,
    token_sha256: String,
    pub created_at: u64,
    #[serde(default)]
    pub revoked_at: Option<u64>,
    /// Project files this token may use. Empty means all of them.
    #[serde(default)]
    pub projects: Vec<String>,
    /// What this token may do. Tokens paired before permissions existed hold all of them.
    #[serde(default)]
    pub permissions: Permissions,
}

impl Agent {
    pub fn allows(&self, file: &str) -> bool {
        self.projects.is_empty() || self.projects.iter().any(|p| p == file)
    }

    pub fn summary(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "color": self.color,
            "createdAt": self.created_at,
            "revokedAt": self.revoked_at,
            "projects": self.projects,
            "permissions": self.permissions,
        })
    }
}

#[derive(Serialize, Deserialize)]
struct File {
    version: u32,
    agents: Vec<Agent>,
}

struct Loaded {
    agents: Vec<Agent>,
    /// The file the agents were read from, to notice when it's replaced.
    stamp: Option<FileStamp>,
    checked: Option<Instant>,
}

pub struct AgentStore {
    path: PathBuf,
    state: Mutex<Loaded>,
}

/// A token shown once, with the agent it belongs to.
pub struct Paired {
    pub agent: Agent,
    pub token: String,
}

fn constant_eq(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

impl AgentStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            state: Mutex::new(Loaded {
                agents: Vec::new(),
                stamp: None,
                checked: None,
            }),
        }
    }

    /// Reads the agents and the stamp of the file they came from.
    fn read_file(&self) -> Result<(Vec<Agent>, Option<FileStamp>)> {
        match read_with_stamp(&self.path) {
            Ok(Some((bytes, stamp))) => {
                let file: File = serde_json::from_slice(&bytes).map_err(|e| {
                    Error::internal(format!("{} is damaged: {e}", self.path.display()))
                })?;
                Ok((file.agents, Some(stamp)))
            }
            Ok(None) => Ok((Vec::new(), None)),
            Err(err) => Err(Error::io(err, "the agent list")),
        }
    }

    /// Re-reads the file if it changed, at most once a second.
    fn refresh(&self, state: &mut Loaded, force: bool) {
        if !force && state.checked.is_some_and(|at| at.elapsed() < RELOAD_EVERY) {
            return;
        }
        state.checked = Some(Instant::now());
        if !force && state.stamp.is_some() && FileStamp::current(&self.path) == state.stamp {
            return;
        }
        match self.read_file() {
            Ok((agents, stamp)) => {
                state.agents = agents;
                state.stamp = stamp;
            }
            Err(err) => tracing::warn!(error = %err.message(), "couldn't read the agent list"),
        }
    }

    /// Holds the lock shared with other processes for one change.
    fn lock_file(&self) -> Result<FileLock> {
        FileLock::acquire(&self.path).map_err(|e| Error::io(e, "the agent list lock"))
    }

    /// Keeps what was just saved as the loaded state. The file lock is still
    /// held, so the stamp read now is the saved file's.
    fn remember(&self, state: &mut Loaded, agents: Vec<Agent>) {
        state.agents = agents;
        state.stamp = FileStamp::current(&self.path);
        state.checked = Some(Instant::now());
    }

    fn save(&self, agents: &[Agent]) -> Result<()> {
        let file = File {
            version: 1,
            agents: agents.to_vec(),
        };
        let bytes = serde_json::to_vec_pretty(&file).map_err(|e| Error::internal(e.to_string()))?;
        write_private(&self.path, &bytes).map_err(|e| Error::io(e, "the agent list"))
    }

    /// Creates a credential with every permission. The token is returned
    /// once and never stored.
    pub fn pair(&self, name: &str, projects: Vec<String>) -> Result<Paired> {
        self.pair_with(name, projects, Permissions::all())
    }

    /// Creates a credential limited to `permissions`. The token is returned
    /// once and never stored.
    pub fn pair_with(
        &self,
        name: &str,
        projects: Vec<String>,
        permissions: Permissions,
    ) -> Result<Paired> {
        let name = clean_label(name, 60);
        if name.is_empty() {
            return Err(Error::invalid(
                "Give the agent a name, such as \"Claude Code\".",
            ));
        }
        // Keep the checked names, so a name typed with spaces around it still matches.
        let projects = projects
            .iter()
            .map(String::as_str)
            .map(crate::files::file_name)
            .collect::<Result<Vec<_>>>()?;
        let mut state = lock(&self.state);
        let _file = self.lock_file()?;
        let (mut agents, _) = self.read_file()?;
        if agents.len() >= MAX_AGENTS {
            return Err(Error::new(
                ErrorCode::Conflict,
                "There are too many paired agents. Revoke some first.",
            ));
        }
        let active = agents.iter().filter(|a| a.revoked_at.is_none()).count();
        let token = format!("{TOKEN_PREFIX}{}", random_hex(TOKEN_HEX_LEN / 2));
        let agent = Agent {
            id: new_id("agt"),
            name,
            color: PALETTE[active % PALETTE.len()].to_string(),
            token_sha256: sha256_hex(&token),
            created_at: now_unix(),
            revoked_at: None,
            projects,
            permissions,
        };
        agents.push(agent.clone());
        self.save(&agents)?;
        self.remember(&mut state, agents);
        Ok(Paired { agent, token })
    }

    /// Finds the active agent a bearer token belongs to.
    pub fn authenticate(&self, token: &str) -> Option<Agent> {
        let token = token.trim();
        if !token.starts_with(TOKEN_PREFIX) || token.len() != TOKEN_PREFIX.len() + TOKEN_HEX_LEN {
            return None;
        }
        let hash = sha256_hex(token);
        let find = |agents: &[Agent]| {
            agents
                .iter()
                .find(|a| a.revoked_at.is_none() && constant_eq(&a.token_sha256, &hash))
                .cloned()
        };
        let mut state = lock(&self.state);
        self.refresh(&mut state, false);
        if let Some(agent) = find(&state.agents) {
            return Some(agent);
        }
        // `delight pair` in another process may have added this token since
        // the last read, inside the once-a-second window: look at the file
        // again (a stat, and a read only if it changed) before refusing.
        if FileStamp::current(&self.path) != state.stamp {
            self.refresh(&mut state, true);
        }
        find(&state.agents)
    }

    pub fn list(&self) -> Vec<Agent> {
        let mut state = lock(&self.state);
        self.refresh(&mut state, true);
        state.agents.clone()
    }

    pub fn active_count(&self) -> usize {
        let mut state = lock(&self.state);
        self.refresh(&mut state, false);
        state
            .agents
            .iter()
            .filter(|a| a.revoked_at.is_none())
            .count()
    }

    /// Revokes by ID, or by name when exactly one active agent has it.
    pub fn revoke(&self, id_or_name: &str) -> Result<Agent> {
        let mut state = lock(&self.state);
        let _file = self.lock_file()?;
        let (mut agents, _) = self.read_file()?;
        let matches: Vec<usize> = agents
            .iter()
            .enumerate()
            .filter(|(_, a)| a.revoked_at.is_none() && (a.id == id_or_name || a.name == id_or_name))
            .map(|(i, _)| i)
            .collect();
        let index = match matches.as_slice() {
            [one] => *one,
            [] => {
                return Err(Error::new(
                    ErrorCode::NotFound,
                    format!("No active agent is called {id_or_name}."),
                ));
            }
            _ => {
                return Err(Error::new(
                    ErrorCode::Conflict,
                    format!("Several agents are called {id_or_name}. Revoke one by its ID."),
                ));
            }
        };
        agents[index].revoked_at = Some(now_unix());
        let agent = agents[index].clone();
        self.save(&agents)?;
        self.remember(&mut state, agents);
        Ok(agent)
    }
}

/// Copyable ways to connect an agent. They read the token from `DELIGHT_TOKEN`,
/// so they're safe to show, paste into docs or share.
pub fn connect_examples(mcp_url: &str) -> Value {
    json!({
        "tokenVariable": "DELIGHT_TOKEN",
        "claude": format!(
            "claude mcp add --transport http delight {mcp_url} --header \"Authorization: Bearer $DELIGHT_TOKEN\""
        ),
        "codex": format!(
            "[mcp_servers.delight]\nurl = \"{mcp_url}\"\nbearer_token_env_var = \"DELIGHT_TOKEN\""
        ),
        "json": {
            "mcpServers": {
                "delight": {
                    "type": "http",
                    "url": mcp_url,
                    "headers": { "Authorization": "Bearer ${DELIGHT_TOKEN}" }
                }
            }
        },
        "identity": "Once connected, the agent names its model and reasoning effort by calling the context tool before its first change.",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairs_authenticates_and_revokes() {
        let dir = tempfile::tempdir().unwrap();
        let store = AgentStore::new(dir.path().join("agents.json"));
        let paired = store.pair("Claude Code", Vec::new()).unwrap();
        assert!(paired.token.starts_with(TOKEN_PREFIX));
        assert_eq!(paired.token.len(), 68);
        let raw = std::fs::read_to_string(dir.path().join("agents.json")).unwrap();
        assert!(
            !raw.contains(&paired.token),
            "the token itself must never be stored"
        );
        let found = store.authenticate(&paired.token).unwrap();
        assert_eq!(found.id, paired.agent.id);
        assert!(store.authenticate("dlt_nope").is_none());
        let other = format!("{TOKEN_PREFIX}{}", "0".repeat(64));
        assert!(store.authenticate(&other).is_none());

        // A second store (another process) sees the revoke through the file.
        let cli = AgentStore::new(dir.path().join("agents.json"));
        cli.revoke(&paired.agent.id).unwrap();
        let mut state = lock(&store.state);
        store.refresh(&mut state, true);
        drop(state);
        assert!(store.authenticate(&paired.token).is_none());
        assert_eq!(store.active_count(), 0);
    }

    #[test]
    fn tokens_keep_their_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let store = AgentStore::new(dir.path().join("agents.json"));
        let read_only = store
            .pair_with("Reader", Vec::new(), Permissions::read_only())
            .unwrap();
        let found = store.authenticate(&read_only.token).unwrap();
        assert_eq!(found.permissions, Permissions::read_only());
        assert_eq!(found.summary()["permissions"], json!(["read", "subscribe"]));

        // A token paired before permissions existed keeps all of them.
        let older: Agent = serde_json::from_value(json!({
            "id": "agt_old",
            "name": "Older",
            "color": "#E5484D",
            "tokenSha256": "00",
            "createdAt": 1,
        }))
        .unwrap();
        assert!(older.permissions.is_all());
    }

    #[test]
    fn examples_hold_no_secrets() {
        let examples = connect_examples("http://127.0.0.1:7410/mcp").to_string();
        assert!(!examples.contains(TOKEN_PREFIX));
        assert!(examples.contains("DELIGHT_TOKEN"));
    }

    #[cfg(unix)]
    #[test]
    fn agent_file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let store = AgentStore::new(dir.path().join("agents.json"));
        store.pair("Codex", Vec::new()).unwrap();
        let mode = std::fs::metadata(dir.path().join("agents.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0);
    }

    #[test]
    fn a_token_paired_by_another_process_works_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agents.json");
        let server = AgentStore::new(path.clone());
        // The server has just read the (empty) list, so the once-a-second
        // reload wouldn't look again yet.
        assert_eq!(server.active_count(), 0);
        let paired = AgentStore::new(path)
            .pair("Container agent", Vec::new())
            .unwrap();
        let found = server.authenticate(&paired.token).unwrap();
        assert_eq!(found.id, paired.agent.id);
    }

    #[test]
    fn processes_sharing_the_file_never_lose_a_change() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agents.json");
        // Two stores on one file stand in for the server and the CLI.
        let server = std::sync::Arc::new(AgentStore::new(path.clone()));
        let cli = AgentStore::new(path.clone());
        let first = server.pair("First", Vec::new()).unwrap();
        let pairing = {
            let server = server.clone();
            std::thread::spawn(move || {
                for n in 0..20 {
                    server.pair(&format!("Agent {n}"), Vec::new()).unwrap();
                }
            })
        };
        cli.revoke(&first.agent.id).unwrap();
        pairing.join().unwrap();

        let fresh = AgentStore::new(path);
        let agents = fresh.list();
        assert_eq!(agents.len(), 21, "every pairing is kept");
        let revoked = agents.iter().find(|a| a.id == first.agent.id).unwrap();
        assert!(revoked.revoked_at.is_some(), "the revocation is kept");
        assert!(fresh.authenticate(&first.token).is_none());
    }
}
