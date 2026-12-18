//! Agent scripts, written in TOML.
//!
//! ```toml
//! name = "two writers"
//! project = "prj_atom0000001"
//! duration_secs = 10
//! pause_ms = 50
//!
//! [[agents]]
//! client_name = "codex-mcp-client"
//! client_version = "0.80.0"
//! model = "gpt-6.3-astra"
//! reasoning_effort = "low"
//! artboard = "ab_billing0001"
//! parent = "n_billingmain1"
//! ```
//!
//! Each agent adds one linked Button under `parent`, then relabels it until
//! the time is up or it has made `max_writes` writes.

use crate::{Result, SimError, fail};
use serde::Deserialize;
use std::path::Path;

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Script {
    pub name: String,
    /// The project every agent writes to.
    pub project: String,
    /// How long the agents write, in seconds.
    pub duration_secs: u64,
    /// Each agent stops after this many writes, if sooner.
    #[serde(default)]
    pub max_writes: Option<u64>,
    /// Pause between one agent's writes, in milliseconds.
    #[serde(default)]
    pub pause_ms: u64,
    /// Printed with the results.
    #[serde(default)]
    pub note: Option<String>,
    pub agents: Vec<AgentScript>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentScript {
    /// `clientInfo.name` sent in `initialize`.
    pub client_name: String,
    #[serde(default = "default_version")]
    pub client_version: String,
    pub model: String,
    pub reasoning_effort: String,
    /// Declared in `context`. Leave it out to let the runtime infer it from
    /// `client_name`.
    #[serde(default)]
    pub client_kind: Option<String>,
    pub artboard: String,
    /// The node the agent's Button goes in.
    pub parent: String,
}

fn default_version() -> String {
    "1.0.0".into()
}

impl Script {
    pub fn parse(text: &str) -> Result<Self> {
        let script: Script = toml::from_str(text)
            .map_err(|err| SimError(format!("The script is invalid: {err}")))?;
        if script.agents.is_empty() {
            return fail("The script has no agents.");
        }
        Ok(script)
    }

    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .map_err(|err| SimError(format!("Couldn't read {}: {err}.", path.display())))?;
        Self::parse(&text)
    }
}
