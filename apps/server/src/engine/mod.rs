//! The boundary between the runtime and the document engine.
//!
//! The runtime owns transport, access, queues and live delivery. Everything about
//! the contents of a `.delight` file (nodes, tokens, components, history, checks)
//! lives behind [`Engine`] and [`Document`]. The SQLite storage and the write
//! engine implement these traits; [`memory::MemoryEngine`] is a stand-in used
//! until they land and in tests.
//!
//! Each open project is owned by one worker thread, so a [`Document`] is only ever
//! used from that thread, one call at a time. Calls arrive in queue order, which
//! is what serializes writes per project.

pub mod memory;

use crate::error::Result;
use serde::Serialize;
use serde_json::{Value, json};
use std::{fmt, path::Path};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CallerKind {
    Agent,
    Person,
}

/// Who made a call. Engines record this as the author of every change.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caller {
    pub kind: CallerKind,
    /// Stable ID of the credential or person.
    pub id: String,
    /// Paired name, such as "Claude Code" or the person's name.
    pub name: String,
    /// Short display name shown on the canvas, such as "Amber Fox".
    pub label: String,
    pub color: String,
    /// Normalized agent client, such as "claude", "codex" or "t3code".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
    /// How to show the client, such as "Claude" or "Codex".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_label: Option<String>,
    /// Client name and version as the agent reported them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
    /// MCP session or editor connection that sent the call.
    pub session: String,
}

impl Caller {
    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).unwrap_or_else(|_| json!({ "id": self.id }))
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub library_revision: u64,
    /// Changes when a restore replaces the current state; older requests then fail.
    pub generation: u64,
}

/// Where a change lands. Written as `project`, `library`, `page:<id>` or `artboard:<id>`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Scope {
    Project,
    Library,
    Page(String),
    Artboard(String),
}

impl Scope {
    /// Accepts `"artboard:<id>"` style strings or `{ "kind": "artboard", "id": "..." }`.
    pub fn parse(value: &Value) -> Option<Scope> {
        match value {
            Value::String(s) => Self::parse_str(s),
            Value::Object(map) => {
                let kind = map.get("kind")?.as_str()?;
                match map.get("id").and_then(Value::as_str) {
                    Some(id) => Self::parse_str(&format!("{kind}:{id}")),
                    None => Self::parse_str(kind),
                }
            }
            _ => None,
        }
    }

    pub fn parse_str(value: &str) -> Option<Scope> {
        match value {
            "project" => Some(Scope::Project),
            "library" => Some(Scope::Library),
            _ => {
                let (kind, id) = value.split_once(':')?;
                if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
                    return None;
                }
                match kind {
                    "page" => Some(Scope::Page(id.to_string())),
                    "artboard" => Some(Scope::Artboard(id.to_string())),
                    _ => None,
                }
            }
        }
    }

    pub fn artboard(&self) -> Option<&str> {
        match self {
            Scope::Artboard(id) => Some(id),
            _ => None,
        }
    }
}

impl fmt::Display for Scope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Scope::Project => f.write_str("project"),
            Scope::Library => f.write_str("library"),
            Scope::Page(id) => write!(f, "page:{id}"),
            Scope::Artboard(id) => write!(f, "artboard:{id}"),
        }
    }
}

impl Serialize for Scope {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

/// One tool call, as both MCP and the editor send it.
#[derive(Debug, Clone)]
pub struct Call {
    /// Tool name, one of the 15 in `mcp::tools`.
    pub tool: String,
    /// Tool arguments, a JSON object. `project` has already been resolved.
    pub args: Value,
    pub caller: Caller,
    /// True when the call changes the document. The runtime has checked that
    /// `scope`, `revision` and `operationId` are present.
    pub mutating: bool,
    pub scope: Option<Scope>,
    pub operation_id: Option<String>,
}

/// What a call produced.
#[derive(Debug, Default)]
pub struct Outcome {
    /// The tool result returned to the caller.
    pub value: Value,
    /// Live changes for viewers. Sent after the caller's acknowledgement.
    pub patches: Vec<Patch>,
}

/// A committed change, sent to editors subscribed to its scope.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub scope: Scope,
    /// The scope's revision after this change.
    pub revision: u64,
    pub body: Value,
}

pub trait Engine: Send + Sync + 'static {
    /// Shown in `/api/runtime` and on startup.
    fn name(&self) -> &'static str;
    /// Whether committed changes survive a restart.
    fn durable(&self) -> bool;
    /// Creates a new project file at `path`. Fails if the file exists.
    fn create(&self, path: &Path, name: &str) -> Result<Box<dyn Document>>;
    /// Opens an existing project file. Refuses newer formats without changing the file.
    fn open(&self, path: &Path) -> Result<Box<dyn Document>>;
    /// Reads a closed file's ID and name cheaply, for listing. `None` when unknown.
    fn peek(&self, _path: &Path) -> Option<ProjectInfo> {
        None
    }
}

pub trait Document: Send + 'static {
    fn info(&self) -> ProjectInfo;
    /// Runs one tool call. Must return only after a mutating call is durably committed.
    fn call(&mut self, call: &Call) -> Result<Outcome>;
    /// Approximate bytes held in memory, used for the cache budget.
    fn memory_bytes(&self) -> usize;
    /// Flushes and releases the file.
    fn close(self: Box<Self>) -> Result<()>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_scopes() {
        assert_eq!(Scope::parse(&json!("project")), Some(Scope::Project));
        assert_eq!(
            Scope::parse(&json!("artboard:ab_1")),
            Some(Scope::Artboard("ab_1".into()))
        );
        assert_eq!(
            Scope::parse(&json!({ "kind": "page", "id": "pg_1" })),
            Some(Scope::Page("pg_1".into()))
        );
        assert_eq!(Scope::parse(&json!("artboard:")), None);
        assert_eq!(Scope::parse(&json!("thing:1")), None);
        assert_eq!(Scope::parse(&json!(3)), None);
        assert_eq!(
            serde_json::to_value(Scope::Artboard("a".into())).unwrap(),
            json!("artboard:a")
        );
    }
}
