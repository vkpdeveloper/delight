//! The attribution feed for the editor (W2-12): who changed what, with the
//! agent's client, model and reasoning effort, newest first.
//!
//! `GET /api/projects/{projectId}/attribution` answers from the same
//! activity log as the MCP `history` tool, with the same artboard and actor
//! filters and the same newest-first order, so the editor and an agent
//! always agree. It adds a filter by client kind (Codex, Claude Code and so
//! on) and, on the first page, the checkpoints with their authors.

use super::App;
use crate::error::{Error, Result};
use axum::{
    Json, Router,
    extract::{Path, Query},
    routing::get,
};
use delight_mcp::{Backend, paging::paginate};
use delight_protocol::{Actor, Checkpoint, ClientKind, HistoryEntry, ProjectId};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Changes per page when the editor doesn't say.
const DEFAULT_LIMIT: usize = 50;
/// Most changes per page, as for MCP `history`.
const MAX_LIMIT: usize = 200;
/// Most checkpoints sent with the first page.
const MAX_CHECKPOINTS: usize = 50;

/// The editor routes for attribution.
pub fn routes(app: Arc<App>) -> Router<Arc<crate::AppState>> {
    Router::new().route(
        "/api/projects/{project_id}/attribution",
        get(
            move |Path(project): Path<String>, Query(query): Query<FeedQuery>| {
                let app = app.clone();
                async move { feed(app, project, query).await }
            },
        ),
    )
}

/// The feed's filters. Every one that is set must match.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedQuery {
    /// Only changes by this actor.
    pub actor_id: Option<String>,
    /// Only changes by agents that connected with this client.
    pub client_kind: Option<ClientKind>,
    /// Only changes to this artboard.
    pub artboard_id: Option<String>,
    /// The `nextCursor` of the previous page.
    pub cursor: Option<String>,
    /// Most changes to return, 1 to 200.
    pub limit: Option<usize>,
}

/// One page of the feed, newest first.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedPage {
    pub entries: Vec<HistoryEntry>,
    /// Only on the first page.
    pub checkpoints: Vec<Checkpoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

async fn feed(app: Arc<App>, project: String, query: FeedQuery) -> Result<Json<FeedPage>> {
    let project = ProjectId::parse(&project)
        .map_err(|_| Error::invalid(format!("`{project}` isn't a project ID.")))?;
    let page = tokio::task::spawn_blocking(move || {
        let runtime = app.runtime();
        let entries = runtime.history(&project)?;
        let checkpoints = if query.cursor.is_none() {
            runtime.checkpoints(&project)?
        } else {
            Vec::new()
        };
        page(entries, checkpoints, &query)
    })
    .await
    .map_err(|_| Error::internal("Reading the activity log failed."))??;
    Ok(Json(page))
}

/// Whether `actor` passes the actor and client filters.
fn actor_matches(actor: &Actor, query: &FeedQuery) -> bool {
    if query
        .actor_id
        .as_deref()
        .is_some_and(|id| actor.id.as_str() != id)
    {
        return false;
    }
    match query.client_kind {
        Some(kind) => actor
            .agent
            .as_ref()
            .is_some_and(|agent| agent.client_kind == kind),
        None => true,
    }
}

/// Filters and pages the log, oldest first as the runtime keeps it, into
/// newest first.
pub fn page(
    entries: Vec<HistoryEntry>,
    checkpoints: Vec<Checkpoint>,
    query: &FeedQuery,
) -> Result<FeedPage> {
    let entries: Vec<HistoryEntry> = entries
        .into_iter()
        .rev()
        .filter(|entry| {
            query.artboard_id.as_deref().is_none_or(|artboard| {
                entry.artboards.keys().any(|id| id.as_str() == artboard)
                    || entry
                        .summary
                        .artboard_ids
                        .iter()
                        .any(|id| id.as_str() == artboard)
            })
        })
        .filter(|entry| actor_matches(&entry.actor, query))
        .collect();
    let limit = query.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let page = paginate("history", entries, query.cursor.as_deref(), limit)?;
    let checkpoints = checkpoints
        .into_iter()
        .rev()
        .filter(|checkpoint| actor_matches(&checkpoint.author, query))
        .filter(|checkpoint| {
            query.artboard_id.as_deref().is_none_or(|artboard| {
                checkpoint
                    .changed_artboards
                    .iter()
                    .any(|id| id.as_str() == artboard)
            })
        })
        .take(MAX_CHECKPOINTS)
        .collect();
    Ok(FeedPage {
        entries: page.items,
        checkpoints,
        next_cursor: page.next_cursor,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn actor(id: &str, client: Option<(&str, &str)>) -> Value {
        let mut actor = json!({
            "id": id,
            "kind": if client.is_some() { "agent" } else { "person" },
            "displayName": "Amber Falcon",
            "color": "#f76b15",
        });
        if let Some((name, kind)) = client {
            actor["agent"] = json!({
                "sessionId": "ses_amberfalcon01",
                "client": { "name": name, "version": "1.0.0" },
                "clientKind": kind,
                "model": "gpt-6.3-astra",
                "reasoningEffort": "high",
            });
        }
        actor
    }

    fn entry(sequence: u64, actor: Value, artboard: &str) -> HistoryEntry {
        let mut artboards = serde_json::Map::new();
        artboards.insert(artboard.to_owned(), json!(sequence));
        serde_json::from_value(json!({
            "sequence": sequence,
            "operationId": format!("op_attribution{sequence:03}"),
            "actor": actor,
            "at": "2026-12-18T09:00:00Z",
            "generation": 1,
            "documentRevision": 1,
            "libraryRevision": 1,
            "artboards": artboards,
            "summary": {
                "created": 0, "updated": 1, "deleted": 0,
                "artboardIds": [artboard], "componentIds": [], "variableIds": [],
            },
            "undoable": true,
        }))
        .expect("entry")
    }

    fn checkpoint(author: Value) -> Checkpoint {
        serde_json::from_value(json!({
            "id": "cp_beforebilling01",
            "name": "Before billing work",
            "author": author,
            "createdAt": "2026-12-18T08:59:00Z",
            "generation": 1,
            "documentRevision": 1,
            "libraryRevision": 1,
            "changedArtboards": ["ab_billing0001"],
            "automatic": false,
            "bytes": 2048,
        }))
        .expect("checkpoint")
    }

    fn log() -> Vec<HistoryEntry> {
        let codex = actor("act_amberfalcon01", Some(("codex-mcp-client", "codex")));
        let claude = actor("act_cobaltheron01", Some(("claude-code", "claudeCode")));
        vec![
            entry(1, codex.clone(), "ab_billing0001"),
            entry(2, claude.clone(), "ab_billing0001"),
            entry(3, codex, "ab_profile0001"),
            entry(4, claude, "ab_billing0001"),
        ]
    }

    fn sequences(page: &FeedPage) -> Vec<u64> {
        page.entries.iter().map(|entry| entry.sequence).collect()
    }

    #[test]
    fn lists_newest_first_with_checkpoints_on_the_first_page() {
        let person = actor("act_mayachen0001", None);
        let page = page(log(), vec![checkpoint(person)], &FeedQuery::default()).unwrap();
        assert_eq!(sequences(&page), [4, 3, 2, 1]);
        assert_eq!(page.checkpoints.len(), 1);
        assert_eq!(page.next_cursor, None);
    }

    #[test]
    fn filters_by_actor_client_kind_and_artboard() {
        let by_actor = FeedQuery {
            actor_id: Some("act_amberfalcon01".into()),
            ..FeedQuery::default()
        };
        assert_eq!(sequences(&page(log(), vec![], &by_actor).unwrap()), [3, 1]);

        let person = actor("act_mayachen0001", None);
        let by_kind = FeedQuery {
            client_kind: Some(ClientKind::ClaudeCode),
            ..FeedQuery::default()
        };
        let claude = page(log(), vec![checkpoint(person)], &by_kind).unwrap();
        assert_eq!(sequences(&claude), [4, 2]);
        assert!(claude.checkpoints.is_empty(), "a person has no client");

        let by_artboard = FeedQuery {
            artboard_id: Some("ab_profile0001".into()),
            ..FeedQuery::default()
        };
        assert_eq!(sequences(&page(log(), vec![], &by_artboard).unwrap()), [3]);
    }

    #[test]
    fn pages_with_the_history_tools_cursor() {
        let first = FeedQuery {
            limit: Some(3),
            ..FeedQuery::default()
        };
        let one = page(log(), vec![], &first).unwrap();
        assert_eq!(sequences(&one), [4, 3, 2]);
        let next = FeedQuery {
            cursor: one.next_cursor.clone(),
            limit: Some(3),
            ..FeedQuery::default()
        };
        let two = page(log(), vec![], &next).unwrap();
        assert_eq!(sequences(&two), [1]);
        assert_eq!(two.next_cursor, None);

        let bad = FeedQuery {
            cursor: Some("nonsense".into()),
            ..FeedQuery::default()
        };
        assert!(page(log(), vec![], &bad).is_err());
    }

    #[test]
    fn answers_in_the_editors_shape() {
        let body =
            serde_json::to_value(page(log(), vec![], &FeedQuery::default()).unwrap()).unwrap();
        assert!(body["entries"][0]["actor"]["agent"]["reasoningEffort"].is_string());
        assert!(body.get("nextCursor").is_none());
        assert!(body["checkpoints"].is_array());
    }
}
