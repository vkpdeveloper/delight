//! Agent identity: who is calling, and the actor stamped on their writes.
//!
//! MCP `initialize` gives only the client's name and version. The runtime
//! keeps them in an [`AgentSession`] with the session's ID. The agent's first
//! `context` call declares its model and reasoning effort; from then on the
//! session has an [`Actor`] in each project it works in:
//!
//! - `clientKind` is the declared one, or a guess from `clientInfo.name`
//!   ([`ClientKind::from_client_name`]).
//! - The display name is the declared one when it is two capitalized words
//!   and no other agent in the project uses it; otherwise one is picked with
//!   [`agent_display_name`], trying seeds until the name is free.
//! - The color comes from [`agent_color`], skipping colors other agents in
//!   the project already use.
//! - Declaring a different model, reasoning effort or client kind later
//!   creates a new actor with a new ID and the same name and color, so each
//!   actor ID maps to exactly one client, model and reasoning effort.

use crate::util::{fnv1a, invalid_request};
use delight_protocol::{
    AGENT_COLORS, Actor, ActorId, ActorKind, AgentDeclaration, AgentInfo, AgentSessionId,
    ClientInfo, ClientKind, MAX_AGENT_FIELD_LEN, ProjectId, ProtocolError, agent_color,
    agent_display_name, is_two_word_name,
};
use std::collections::{BTreeMap, BTreeSet};

/// One MCP session: the client that connected and, once it has called
/// `context`, its declaration and its actor in each project.
///
/// The transport creates one per `Mcp-Session-Id` after `initialize` and
/// passes it to every [`crate::McpTools::call_tool`].
#[derive(Clone, Debug, PartialEq)]
pub struct AgentSession {
    session_id: AgentSessionId,
    client: ClientInfo,
    declaration: Option<AgentDeclaration>,
    actors: BTreeMap<ProjectId, Actor>,
}

impl AgentSession {
    pub fn new(session_id: AgentSessionId, client: ClientInfo) -> Self {
        Self {
            session_id,
            client,
            declaration: None,
            actors: BTreeMap::new(),
        }
    }

    pub fn session_id(&self) -> &AgentSessionId {
        &self.session_id
    }

    /// The `clientInfo` from `initialize`.
    pub fn client(&self) -> &ClientInfo {
        &self.client
    }

    /// The latest declaration from `context`, if any.
    pub fn declaration(&self) -> Option<&AgentDeclaration> {
        self.declaration.as_ref()
    }

    /// This session's actor in `project`, once known.
    pub fn actor(&self, project: &ProjectId) -> Option<&Actor> {
        self.actors.get(project)
    }

    /// The agent identity this session declared, for
    /// [`delight_protocol::mcp::check_agent_identity`].
    pub fn agent_info(&self) -> Option<&AgentInfo> {
        if self.declaration.is_none() {
            return None;
        }
        self.actors.values().find_map(|actor| actor.agent.as_ref())
    }

    /// Records a declaration and the actor it produced in `project`.
    pub fn declare(&mut self, declaration: AgentDeclaration, project: ProjectId, actor: Actor) {
        self.declaration = Some(declaration);
        self.actors.insert(project, actor);
    }

    /// Records this session's actor in another project, made from the
    /// existing declaration.
    pub fn set_actor(&mut self, project: ProjectId, actor: Actor) {
        self.actors.insert(project, actor);
    }
}

/// Checks and normalizes a declaration: `model` and `reasoningEffort` must
/// be non-empty and at most 64 characters; surrounding spaces are dropped.
pub fn validate_declaration(
    declaration: &AgentDeclaration,
) -> Result<AgentDeclaration, ProtocolError> {
    let field = |value: &str, path: &str| -> Result<String, ProtocolError> {
        let value = value.trim();
        if value.is_empty() || value.chars().count() > MAX_AGENT_FIELD_LEN {
            let mut error = invalid_request(
                path,
                format!("`{path}` must be 1 to {MAX_AGENT_FIELD_LEN} characters."),
            );
            error.details.next_action = Some(
                "Declare the model you run on and your reasoning effort; send `unknown` for the \
                 effort when your host does not say."
                    .into(),
            );
            return Err(error);
        }
        Ok(value.to_owned())
    };
    Ok(AgentDeclaration {
        model: field(&declaration.model, "agent.model")?,
        reasoning_effort: field(&declaration.reasoning_effort, "agent.reasoningEffort")?,
        display_name: declaration
            .display_name
            .as_ref()
            .map(|name| name.trim().to_owned())
            .filter(|name| !name.is_empty()),
        client_kind: declaration.client_kind,
    })
}

/// The actor a session gets in a project.
///
/// `previous` is this session's earlier actor in the project, if any.
/// `others` are the other agents in the project (their names and colors are
/// taken); actors of the same session are ignored.
pub fn assign_identity(
    declaration: &AgentDeclaration,
    session_id: &AgentSessionId,
    client: &ClientInfo,
    previous: Option<&Actor>,
    others: &[Actor],
) -> Actor {
    let client_kind = declaration
        .client_kind
        .unwrap_or_else(|| ClientKind::from_client_name(&client.name));
    let info = AgentInfo {
        session_id: session_id.clone(),
        client: client.clone(),
        client_kind,
        model: declaration.model.clone(),
        reasoning_effort: declaration.reasoning_effort.clone(),
    };
    if let Some(previous) = previous {
        if previous.agent.as_ref() == Some(&info) {
            return previous.clone();
        }
        return Actor {
            id: ActorId::generate(),
            kind: ActorKind::Agent,
            display_name: previous.display_name.clone(),
            color: previous.color.clone(),
            agent: Some(info),
        };
    }

    let others: Vec<&Actor> = others
        .iter()
        .filter(|actor| {
            actor
                .agent
                .as_ref()
                .is_none_or(|agent| agent.session_id != *session_id)
        })
        .collect();
    let taken_names: BTreeSet<&str> = others
        .iter()
        .map(|actor| actor.display_name.as_str())
        .collect();
    let taken_colors: BTreeSet<&str> = others.iter().map(|actor| actor.color.as_str()).collect();
    let seed = fnv1a(session_id.as_str());

    let display_name = match declaration.display_name.as_deref() {
        Some(name) if is_two_word_name(name) && !taken_names.contains(name) => name.to_owned(),
        _ => (0..256u64)
            .map(|step| agent_display_name(seed.wrapping_add(step)))
            .find(|name| !taken_names.contains(name.as_str()))
            .unwrap_or_else(|| agent_display_name(seed)),
    };
    let color = (0..AGENT_COLORS.len() as u64)
        .map(|step| agent_color(seed.wrapping_add(step)))
        .find(|color| !taken_colors.contains(color))
        .unwrap_or_else(|| agent_color(seed));

    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Agent,
        display_name,
        color: color.to_owned(),
        agent: Some(info),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn declaration(model: &str, effort: &str) -> AgentDeclaration {
        AgentDeclaration {
            model: model.into(),
            reasoning_effort: effort.into(),
            display_name: None,
            client_kind: None,
        }
    }

    fn client(name: &str) -> ClientInfo {
        ClientInfo {
            name: name.into(),
            version: "1.0.0".into(),
        }
    }

    #[test]
    fn rejects_empty_or_long_fields() {
        assert!(validate_declaration(&declaration(" ", "high")).is_err());
        assert!(validate_declaration(&declaration("gpt", "")).is_err());
        assert!(validate_declaration(&declaration(&"m".repeat(65), "high")).is_err());
        let ok = validate_declaration(&declaration(" gpt-6.3-astra ", "unknown")).unwrap();
        assert_eq!(ok.model, "gpt-6.3-astra");
    }

    #[test]
    fn keeps_a_free_declared_name_and_replaces_a_taken_one() {
        let mut wanted = declaration("claude-sonnet-4-5", "medium");
        wanted.display_name = Some("Cobalt Heron".into());
        let first = assign_identity(
            &wanted,
            &AgentSessionId::generate(),
            &client("claude-code"),
            None,
            &[],
        );
        assert_eq!(first.display_name, "Cobalt Heron");
        let second = assign_identity(
            &wanted,
            &AgentSessionId::generate(),
            &client("claude-code"),
            None,
            std::slice::from_ref(&first),
        );
        assert_ne!(second.display_name, "Cobalt Heron");
        assert!(is_two_word_name(&second.display_name));
        assert_ne!(second.color, first.color);
    }

    #[test]
    fn a_different_model_is_a_new_actor_with_the_same_name_and_color() {
        let session = AgentSessionId::generate();
        let codex = client("codex-mcp-client");
        let first = assign_identity(
            &declaration("gpt-6.3-astra", "high"),
            &session,
            &codex,
            None,
            &[],
        );
        let same = assign_identity(
            &declaration("gpt-6.3-astra", "high"),
            &session,
            &codex,
            Some(&first),
            &[],
        );
        assert_eq!(same, first);
        let changed = assign_identity(
            &declaration("gpt-6.3-astra", "low"),
            &session,
            &codex,
            Some(&first),
            &[],
        );
        assert_ne!(changed.id, first.id);
        assert_eq!(changed.display_name, first.display_name);
        assert_eq!(changed.color, first.color);
        assert_eq!(changed.agent.unwrap().reasoning_effort, "low");
    }
}
