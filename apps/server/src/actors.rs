//! Who people and agents are: the actors stamped on every change.
//!
//! An agent becomes an actor when it calls `context` with its
//! [`AgentDeclaration`]. Its client kind comes from the declaration or is
//! guessed from `clientInfo.name`. Its two-word display name is the declared
//! one when that is valid and free in the project, otherwise one from
//! `agent_display_name`; its color is one of `AGENT_COLORS` that no other
//! active agent in the project uses, when one is left. Declaring a different
//! model, reasoning effort or client kind later makes a new actor with the
//! same name and color, so each actor ID maps to exactly one configuration.

use crate::{
    error::{Error, ErrorCode},
    util::{lock, seed},
};
use delight_protocol::{
    AGENT_COLORS, Actor, ActorId, ActorKind, AgentDeclaration, AgentInfo, AgentSessionId,
    ClientInfo, ClientKind, MAX_AGENT_FIELD_LEN, ProjectId, agent_color, agent_display_name,
    is_two_word_name,
};
use std::{collections::HashMap, sync::Mutex};

/// How many seeds to try for a free display name before reusing one.
const NAME_TRIES: u64 = 256;

struct Active {
    project: ProjectId,
    actor: Actor,
}

/// The agents currently working, by session, for unique names and colors.
#[derive(Default)]
pub struct Actors {
    active: Mutex<HashMap<AgentSessionId, Active>>,
}

impl Actors {
    pub fn new() -> Self {
        Self::default()
    }

    /// Turns a declaration into the session's actor for `project`.
    pub fn declare(
        &self,
        session_id: &AgentSessionId,
        client: &ClientInfo,
        project: &ProjectId,
        declaration: &AgentDeclaration,
    ) -> Result<Actor, Error> {
        let model = checked_field("model", &declaration.model)?;
        let effort = checked_field("reasoningEffort", &declaration.reasoning_effort)?;
        let client_kind = declaration
            .client_kind
            .unwrap_or_else(|| ClientKind::from_client_name(&client.name));

        let mut active = lock(&self.active);
        if let Some(current) = active.get_mut(session_id)
            && let Some(agent) = &current.actor.agent
        {
            let same = agent.model == model
                && agent.reasoning_effort == effort
                && agent.client_kind == client_kind;
            if same {
                current.project = project.clone();
                return Ok(current.actor.clone());
            }
            // A new configuration keeps the session's name and color.
            let actor = agent_actor(
                session_id,
                client,
                client_kind,
                model,
                effort,
                current.actor.display_name.clone(),
                current.actor.color.clone(),
            );
            current.actor = actor.clone();
            current.project = project.clone();
            return Ok(actor);
        }

        let others: Vec<&Actor> = active
            .iter()
            .filter(|(id, a)| *id != session_id && &a.project == project)
            .map(|(_, a)| &a.actor)
            .collect();
        let name_taken = |name: &str| others.iter().any(|a| a.display_name == name);
        let start = seed(session_id.as_str());
        let display_name = declaration
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|&name| is_two_word_name(name) && !name_taken(name))
            .map(str::to_owned)
            .or_else(|| {
                (0..NAME_TRIES)
                    .map(|i| agent_display_name(start.wrapping_add(i)))
                    .find(|name| !name_taken(name.as_str()))
            })
            .unwrap_or_else(|| agent_display_name(start));
        let color = (0..AGENT_COLORS.len() as u64)
            .map(|i| agent_color(start.wrapping_add(i)))
            .find(|color| !others.iter().any(|a| a.color == *color))
            .unwrap_or_else(|| agent_color(start))
            .to_string();

        let actor = agent_actor(
            session_id,
            client,
            client_kind,
            model,
            effort,
            display_name,
            color,
        );
        active.insert(
            session_id.clone(),
            Active {
                project: project.clone(),
                actor: actor.clone(),
            },
        );
        Ok(actor)
    }

    /// The session ended; its name and color are free again.
    pub fn release(&self, session_id: &AgentSessionId) {
        lock(&self.active).remove(session_id);
    }

    /// Active agent actors, for `/api/runtime`.
    pub fn active(&self) -> Vec<Actor> {
        lock(&self.active)
            .values()
            .map(|a| a.actor.clone())
            .collect()
    }
}

fn checked_field(name: &str, value: &str) -> Result<String, Error> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > MAX_AGENT_FIELD_LEN {
        return Err(Error::new(
            ErrorCode::InvalidRequest,
            format!("`agent.{name}` must be 1 to {MAX_AGENT_FIELD_LEN} characters."),
        )
        .next("Send your exact model ID and reasoning effort; use `unknown` for an effort your host doesn't report."));
    }
    if value.chars().any(char::is_control) {
        return Err(Error::new(
            ErrorCode::InvalidRequest,
            format!("`agent.{name}` can't contain control characters."),
        ));
    }
    Ok(value.to_owned())
}

fn agent_actor(
    session_id: &AgentSessionId,
    client: &ClientInfo,
    client_kind: ClientKind,
    model: String,
    reasoning_effort: String,
    display_name: String,
    color: String,
) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Agent,
        display_name,
        color,
        agent: Some(AgentInfo {
            session_id: session_id.clone(),
            client: client.clone(),
            client_kind,
            model,
            reasoning_effort,
        }),
    }
}

/// The actor for a person using the editor. Stable for the same viewer, so
/// every tab of one person shares an actor ID.
pub fn person(viewer_id: &str, name: &str, color: &str) -> Actor {
    let digest = crate::util::sha256_hex(viewer_id);
    let name = crate::util::clean_label(name, 64);
    Actor {
        id: ActorId(format!("act_{}", &digest[..32])),
        kind: ActorKind::Person,
        display_name: if name.is_empty() { "You".into() } else { name },
        color: color.to_string(),
        agent: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(name: &str) -> ClientInfo {
        ClientInfo {
            name: name.into(),
            version: "1.0".into(),
        }
    }

    fn declaration(model: &str, effort: &str) -> AgentDeclaration {
        AgentDeclaration {
            model: model.into(),
            reasoning_effort: effort.into(),
            display_name: None,
            client_kind: None,
        }
    }

    #[test]
    fn tells_agents_apart_in_one_project() {
        let actors = Actors::new();
        let project = ProjectId::generate();
        let (a, b) = (AgentSessionId::generate(), AgentSessionId::generate());
        let codex = actors
            .declare(
                &a,
                &client("codex-mcp-client"),
                &project,
                &declaration("gpt-6.3-astra", "high"),
            )
            .unwrap();
        let claude = actors
            .declare(
                &b,
                &client("claude-code"),
                &project,
                &declaration("claude-sonnet-4-5", "medium"),
            )
            .unwrap();
        assert_ne!(codex.display_name, claude.display_name);
        assert_ne!(codex.color, claude.color);
        assert!(is_two_word_name(&codex.display_name));
        let (ca, cb) = (codex.agent.unwrap(), claude.agent.unwrap());
        assert_eq!(ca.client_kind, ClientKind::Codex);
        assert_eq!(cb.client_kind, ClientKind::ClaudeCode);
        assert_eq!(cb.model, "claude-sonnet-4-5");
        assert_eq!(cb.client.version, "1.0");
    }

    #[test]
    fn same_declaration_keeps_the_actor_and_a_new_one_keeps_the_name() {
        let actors = Actors::new();
        let project = ProjectId::generate();
        let session = AgentSessionId::generate();
        let first = actors
            .declare(
                &session,
                &client("codex"),
                &project,
                &declaration("m1", "low"),
            )
            .unwrap();
        let again = actors
            .declare(
                &session,
                &client("codex"),
                &project,
                &declaration("m1", "low"),
            )
            .unwrap();
        assert_eq!(first.id, again.id);
        let changed = actors
            .declare(
                &session,
                &client("codex"),
                &project,
                &declaration("m1", "high"),
            )
            .unwrap();
        assert_ne!(first.id, changed.id);
        assert_eq!(first.display_name, changed.display_name);
        assert_eq!(first.color, changed.color);
    }

    #[test]
    fn honours_a_free_declared_name_and_rejects_bad_fields() {
        let actors = Actors::new();
        let project = ProjectId::generate();
        let mut wanted = declaration("m", "unknown");
        wanted.display_name = Some("Cobalt Heron".into());
        wanted.client_kind = Some(ClientKind::Claude);
        let first = actors
            .declare(&AgentSessionId::generate(), &client("x"), &project, &wanted)
            .unwrap();
        assert_eq!(first.display_name, "Cobalt Heron");
        assert_eq!(first.agent.unwrap().client_kind, ClientKind::Claude);
        let second = actors
            .declare(&AgentSessionId::generate(), &client("x"), &project, &wanted)
            .unwrap();
        assert_ne!(second.display_name, "Cobalt Heron");
        let err = actors
            .declare(
                &AgentSessionId::generate(),
                &client("x"),
                &project,
                &declaration("", "low"),
            )
            .unwrap_err();
        assert_eq!(err.code(), ErrorCode::InvalidRequest);
    }

    #[test]
    fn people_keep_one_actor() {
        let a = person("local", "Ada", "#5452D1");
        let b = person("local", "Ada", "#5452D1");
        assert_eq!(a.id, b.id);
        assert!(a.id.is_valid());
        assert_eq!(a.kind, ActorKind::Person);
        assert!(a.agent.is_none());
    }
}
