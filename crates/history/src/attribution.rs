//! Checks that every recorded change says exactly who made it.
//!
//! A checkpoint author and every activity entry carry the full [`Actor`] as
//! it was at that moment. For an agent that means its two-word display name,
//! its color, and an [`delight_protocol::AgentInfo`] with the session, the
//! client (name, version and kind, such as Codex or Claude Code), the model
//! and the reasoning effort. History refuses an agent actor that is missing
//! any of these, so the answer to "which agent, client, model and effort made
//! this" is never lost.

use crate::error::{HistoryError, Result};
use delight_protocol::{Actor, ActorKind, MAX_AGENT_FIELD_LEN, is_two_word_name};

/// Checks that an actor is complete enough to stamp on history.
pub fn validate_actor(actor: &Actor) -> Result<()> {
    if !actor.id.is_valid() {
        return Err(
            HistoryError::invalid(format!("`{}` is not a valid actor ID.", actor.id))
                .with_path("actor.id"),
        );
    }
    if actor.display_name.trim().is_empty() {
        return Err(HistoryError::invalid("Every actor needs a display name.")
            .with_path("actor.displayName"));
    }
    match (actor.kind, &actor.agent) {
        (ActorKind::Agent, None) => Err(agent_error(
            "An agent actor must carry its client, model and reasoning effort.",
            "actor.agent",
        )),
        (ActorKind::Agent, Some(agent)) => {
            if !is_two_word_name(&actor.display_name) {
                return Err(agent_error(
                    format!(
                        "Agent display name `{}` is not two capitalised words.",
                        actor.display_name
                    ),
                    "actor.displayName",
                ));
            }
            if !agent.session_id.is_valid() {
                return Err(agent_error(
                    "The agent's session ID is malformed.",
                    "actor.agent.sessionId",
                ));
            }
            if agent.client.name.trim().is_empty() {
                return Err(agent_error(
                    "The agent's client name is missing.",
                    "actor.agent.client.name",
                ));
            }
            for (value, path) in [
                (&agent.model, "actor.agent.model"),
                (&agent.reasoning_effort, "actor.agent.reasoningEffort"),
            ] {
                if value.trim().is_empty() || value.len() > MAX_AGENT_FIELD_LEN {
                    return Err(agent_error(
                        format!(
                            "The agent's {} must be 1 to {MAX_AGENT_FIELD_LEN} characters.",
                            field_name(path)
                        ),
                        path,
                    ));
                }
            }
            Ok(())
        }
        (ActorKind::Person | ActorKind::System, Some(_)) => Err(HistoryError::invalid(
            "Only agent actors carry agent details.",
        )
        .with_path("actor.agent")),
        (ActorKind::Person | ActorKind::System, None) => Ok(()),
    }
}

fn agent_error(message: impl Into<String>, path: &str) -> HistoryError {
    HistoryError::new(delight_protocol::ErrorCode::AgentIdentityRequired, message)
        .with_path(path)
        .with_next_action(
            "Call `context` with `agent: { model, reasoningEffort }`, then retry this call.",
        )
}

fn field_name(path: &str) -> &'static str {
    if path.ends_with("model") {
        "model"
    } else {
        "reasoning effort"
    }
}

/// A one-line description of an actor for labels and logs, such as
/// `Amber Falcon (Codex, gpt-6.3-astra, high)`.
pub fn describe_actor(actor: &Actor) -> String {
    match &actor.agent {
        Some(agent) => format!(
            "{} ({}, {}, {})",
            actor.display_name,
            agent.client_kind.label(),
            agent.model,
            agent.reasoning_effort
        ),
        None => actor.display_name.clone(),
    }
}
