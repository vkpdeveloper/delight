//! Who changed what: people, agents and the runtime itself.
//!
//! Every write, history entry, checkpoint, issue and presence record is
//! stamped with an [`ActorId`]. An agent's actor carries an [`AgentInfo`]:
//! which client it connected with (so the editor can tell a Codex cursor from
//! a Claude Code cursor), the model, the reasoning effort, a short two-word
//! display name for its cursor label and a color.
//!
//! How an agent declares itself: MCP `initialize` gives only the client's name
//! and version. The model and reasoning effort are declared in the required
//! `agent` field of the `context` tool, which every agent calls first. Until
//! it does, every mutating tool fails with `agent_identity_required`. Calling
//! `context` again with a different model or effort creates a new actor for
//! the same session (same display name and color), so every stamped
//! [`ActorId`] maps to exactly one client, model and reasoning effort.

use crate::ids::{ActorId, AgentSessionId};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ActorKind {
    Person,
    Agent,
    /// The runtime itself, for example an automatic checkpoint.
    System,
}

/// The agent client that connected. Stable, so the editor can show a mark
/// for it on the cursor label and in attribution.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ClientKind {
    Codex,
    ClaudeCode,
    /// Claude in the Claude apps (desktop, web or mobile).
    Claude,
    Cursor,
    Vscode,
    Gemini,
    Other,
}

impl ClientKind {
    /// Best guess from the `clientInfo.name` an MCP client sends in
    /// `initialize`. An agent can override it in its declaration.
    pub fn from_client_name(name: &str) -> Self {
        let name = name.to_ascii_lowercase();
        if name.contains("codex") {
            Self::Codex
        } else if name.contains("claude-code") || name.contains("claude code") {
            Self::ClaudeCode
        } else if name.contains("claude") {
            Self::Claude
        } else if name.contains("cursor") {
            Self::Cursor
        } else if name.contains("vscode") || name.contains("visual studio code") {
            Self::Vscode
        } else if name.contains("gemini") {
            Self::Gemini
        } else {
            Self::Other
        }
    }

    /// The label the editor shows next to an agent's name.
    pub fn label(self) -> &'static str {
        match self {
            Self::Codex => "Codex",
            Self::ClaudeCode => "Claude Code",
            Self::Claude => "Claude",
            Self::Cursor => "Cursor",
            Self::Vscode => "VS Code",
            Self::Gemini => "Gemini",
            Self::Other => "Agent",
        }
    }
}

/// The MCP client as reported in `initialize`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ClientInfo {
    pub name: String,
    pub version: String,
}

/// What an agent declares about itself in the `context` tool.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AgentDeclaration {
    /// The model ID the agent runs on, for example `gpt-6.3-astra` or
    /// `claude-sonnet-4-5`. Required.
    pub model: String,
    /// The reasoning effort, for example `low`, `medium`, `high`, `xhigh` or
    /// `max`. Use `unknown` when the host does not say. Required.
    pub reasoning_effort: String,
    /// A preferred two-word display name. The runtime assigns one when absent
    /// or when another agent in the project already uses it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    /// Overrides the client kind guessed from `clientInfo.name`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_kind: Option<ClientKind>,
}

/// Identity of an agent actor.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub session_id: AgentSessionId,
    pub client: ClientInfo,
    pub client_kind: ClientKind,
    pub model: String,
    pub reasoning_effort: String,
}

/// A person, agent or the runtime.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Actor {
    pub id: ActorId,
    pub kind: ActorKind,
    /// A person's name, or an agent's two-word display name such as
    /// `Amber Fox`.
    pub display_name: String,
    /// Cursor and attribution color as `#rrggbb`.
    pub color: String,
    /// Present exactly when `kind` is `agent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentInfo>,
}

/// Longest accepted model or reasoning effort string.
pub const MAX_AGENT_FIELD_LEN: usize = 64;

/// Whether `name` is two words of 2 to 12 ASCII letters each, separated by
/// one space, each starting with a capital letter.
pub fn is_two_word_name(name: &str) -> bool {
    let mut words = name.split(' ');
    let valid = |word: Option<&str>| {
        word.is_some_and(|w| {
            (2..=12).contains(&w.len())
                && w.bytes().all(|b| b.is_ascii_alphabetic())
                && w.as_bytes()[0].is_ascii_uppercase()
        })
    };
    valid(words.next()) && valid(words.next()) && words.next().is_none()
}

const NAME_ADJECTIVES: [&str; 16] = [
    "Amber", "Brisk", "Cobalt", "Coral", "Fern", "Golden", "Indigo", "Jade", "Lunar", "Maple",
    "Nimble", "Quiet", "Rapid", "Silver", "Solar", "Velvet",
];

const NAME_NOUNS: [&str; 16] = [
    "Falcon", "Fox", "Heron", "Lynx", "Otter", "Owl", "Panda", "Raven", "Robin", "Seal", "Sparrow",
    "Swift", "Tiger", "Wren", "Yak", "Zebra",
];

/// Agent colors, chosen to stay distinct on Light and Dark canvases.
pub const AGENT_COLORS: [&str; 12] = [
    "#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#0090ff", "#3e63dd", "#8e4ec6",
    "#d6409f", "#ab6400", "#6e56cf", "#00a2c7",
];

/// A deterministic two-word display name for an agent from a seed. The
/// runtime tries successive seeds until the name is unused in the project.
pub fn agent_display_name(seed: u64) -> String {
    let adjective = NAME_ADJECTIVES[(seed % 16) as usize];
    let noun = NAME_NOUNS[((seed / 16) % 16) as usize];
    format!("{adjective} {noun}")
}

/// A deterministic agent color from a seed.
pub fn agent_color(seed: u64) -> &'static str {
    AGENT_COLORS[(seed % AGENT_COLORS.len() as u64) as usize]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guesses_client_kind() {
        assert_eq!(
            ClientKind::from_client_name("codex-mcp-client"),
            ClientKind::Codex
        );
        assert_eq!(
            ClientKind::from_client_name("claude-code"),
            ClientKind::ClaudeCode
        );
        assert_eq!(
            ClientKind::from_client_name("Claude Desktop"),
            ClientKind::Claude
        );
        assert_eq!(
            ClientKind::from_client_name("cursor-vscode"),
            ClientKind::Cursor
        );
        assert_eq!(
            ClientKind::from_client_name("Visual Studio Code"),
            ClientKind::Vscode
        );
        assert_eq!(ClientKind::from_client_name("mystery"), ClientKind::Other);
    }

    #[test]
    fn display_names_are_two_words() {
        for seed in 0..256 {
            assert!(is_two_word_name(&agent_display_name(seed)));
        }
        assert!(!is_two_word_name("amber fox"));
        assert!(!is_two_word_name("Amber"));
        assert!(!is_two_word_name("Amber Fox Two"));
        assert!(!is_two_word_name("Amber  Fox"));
    }
}
