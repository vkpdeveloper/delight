//! The activity log: one attributed entry per committed write, and
//! attribution queries over it.

use crate::History;
use crate::attribution::validate_actor;
use crate::error::{HistoryError, Result};
use crate::store::{ActivityQuery, ActivityRecord, SnapshotStore, TouchedNode};
use delight_protocol::mcp::{HistoryAction, HistoryInput, HistoryOutput};
use delight_protocol::{
    Actor, ArtboardId, ChangeSummary, Generation, HistoryEntry, MAX_LABEL_LEN, Node, NodeId,
    OperationId, PropKey, Revision,
};
use std::collections::BTreeMap;

/// Default and largest page size for activity queries.
pub const DEFAULT_PAGE: usize = 50;
pub const MAX_PAGE: usize = 500;

/// A committed write to record. The sequence is assigned by the log.
#[derive(Clone, Debug, PartialEq)]
pub struct NewEntry {
    pub operation_id: OperationId,
    /// The actor as it is at the moment of the write.
    pub actor: Actor,
    pub label: Option<String>,
    /// RFC 3339 UTC.
    pub at: String,
    pub generation: Generation,
    pub document_revision: Revision,
    pub library_revision: Revision,
    /// New revision of every artboard the write changed.
    pub artboards: BTreeMap<ArtboardId, Revision>,
    pub summary: ChangeSummary,
    pub undoable: bool,
    /// The nodes the write changed, for node and property attribution.
    pub touched: Vec<TouchedNode>,
}

/// One page of activity, newest first.
#[derive(Clone, Debug, PartialEq)]
pub struct ActivityPage {
    pub entries: Vec<HistoryEntry>,
    /// Pass back to get the next, older page.
    pub next_cursor: Option<String>,
}

impl<S: SnapshotStore> History<S> {
    /// Appends a committed write to the activity log and returns its entry.
    /// The actor must be complete: an agent carries its two-word name,
    /// client, model and reasoning effort.
    pub fn record_write(&mut self, write: NewEntry) -> Result<HistoryEntry> {
        validate_actor(&write.actor)?;
        if !write.operation_id.is_valid() {
            return Err(HistoryError::invalid(format!(
                "`{}` is not a valid operation ID.",
                write.operation_id
            ))
            .with_path("operationId"));
        }
        if write
            .label
            .as_ref()
            .is_some_and(|label| label.chars().count() > MAX_LABEL_LEN)
        {
            return Err(HistoryError::invalid(format!(
                "A label is at most {MAX_LABEL_LEN} characters."
            ))
            .with_path("label"));
        }
        let entry = HistoryEntry {
            sequence: self.store.last_sequence()? + 1,
            operation_id: write.operation_id,
            actor: write.actor,
            label: write.label,
            at: write.at,
            generation: write.generation,
            document_revision: write.document_revision,
            library_revision: write.library_revision,
            artboards: write.artboards,
            summary: write.summary,
            undoable: write.undoable,
        };
        self.store.append_activity(&ActivityRecord {
            entry: entry.clone(),
            touched: write.touched,
        })?;
        Ok(entry)
    }

    /// Activity matching the query, newest first, one page at a time.
    /// `cursor` is the `next_cursor` of the previous page.
    pub fn activity(&self, query: &ActivityQuery, cursor: Option<&str>) -> Result<ActivityPage> {
        let limit = query.limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE);
        let mut paged = query.clone();
        if let Some(cursor) = cursor {
            let before = parse_cursor(cursor)?;
            paged.before_sequence = Some(
                paged
                    .before_sequence
                    .map_or(before, |earlier| earlier.min(before)),
            );
        }
        paged.limit = Some(limit + 1);
        let mut records = self.store.activity(&paged)?;
        let next_cursor = if records.len() > limit {
            records.truncate(limit);
            records
                .last()
                .map(|record| format!("s{}", record.entry.sequence))
        } else {
            None
        };
        Ok(ActivityPage {
            entries: records.into_iter().map(|record| record.entry).collect(),
            next_cursor,
        })
    }

    /// The latest write that changed a node, if any was recorded.
    pub fn last_change_to_node(&self, node_id: &NodeId) -> Result<Option<HistoryEntry>> {
        self.latest(ActivityQuery {
            node_id: Some(node_id.clone()),
            ..ActivityQuery::default()
        })
    }

    /// The latest write that set or unset one property of a node.
    pub fn last_change_to_property(
        &self,
        node_id: &NodeId,
        key: &PropKey,
    ) -> Result<Option<HistoryEntry>> {
        self.latest(ActivityQuery {
            node_id: Some(node_id.clone()),
            property: Some(key.clone()),
            ..ActivityQuery::default()
        })
    }

    /// Answers the MCP `history` tool's `list` action. Undo and redo belong
    /// to the undo service.
    pub fn list_for_tool(&self, input: &HistoryInput) -> Result<HistoryOutput> {
        if input.action != HistoryAction::List {
            return Err(HistoryError::invalid(
                "Undo and redo are handled by the undo service, not the activity log.",
            )
            .with_path("action"));
        }
        let query = ActivityQuery {
            actor_id: input.actor_id.clone(),
            artboard_id: input.artboard_id.clone(),
            operation_id: input.operation_id.clone(),
            limit: input.limit.map(|limit| limit as usize),
            ..ActivityQuery::default()
        };
        let page = self.activity(&query, input.cursor.as_deref())?;
        Ok(HistoryOutput {
            entries: page.entries,
            next_undo: None,
            next_redo: None,
            result: None,
            next_cursor: page.next_cursor,
        })
    }

    fn latest(&self, mut query: ActivityQuery) -> Result<Option<HistoryEntry>> {
        query.limit = Some(1);
        Ok(self
            .store
            .activity(&query)?
            .into_iter()
            .next()
            .map(|record| record.entry))
    }
}

fn parse_cursor(cursor: &str) -> Result<u64> {
    cursor
        .strip_prefix('s')
        .and_then(|sequence| sequence.parse().ok())
        .ok_or_else(|| {
            HistoryError::invalid(format!("`{cursor}` is not an activity cursor."))
                .with_path("cursor")
        })
}

/// The property keys that differ between two versions of a node, with plain
/// fields named `name`, `visible`, `locked`, `parent`, `order`, `slot`,
/// `instance` and `interactions`. Use it to fill [`TouchedNode::props`]: for a created node pass
/// `None` as `before`, for a deleted one `None` as `after`.
pub fn changed_props(before: Option<&Node>, after: Option<&Node>) -> Vec<PropKey> {
    let empty = BTreeMap::new();
    let before_props = before.map_or(&empty, |node| &node.props);
    let after_props = after.map_or(&empty, |node| &node.props);
    let mut keys: Vec<PropKey> = before_props
        .keys()
        .chain(after_props.keys())
        .filter(|key| before_props.get(*key) != after_props.get(*key))
        .cloned()
        .collect();
    keys.sort();
    keys.dedup();
    let fields: [(&str, bool); 8] = [
        ("name", before.map(|n| &n.name) != after.map(|n| &n.name)),
        (
            "visible",
            before.map(|n| n.visible) != after.map(|n| n.visible),
        ),
        (
            "locked",
            before.map(|n| n.locked) != after.map(|n| n.locked),
        ),
        (
            "parent",
            before.map(|n| &n.parent_id) != after.map(|n| &n.parent_id),
        ),
        ("order", before.map(|n| &n.order) != after.map(|n| &n.order)),
        ("slot", before.map(|n| &n.slot) != after.map(|n| &n.slot)),
        (
            "instance",
            before.map(|n| &n.instance) != after.map(|n| &n.instance),
        ),
        (
            "interactions",
            before.map(|n| &n.interactions) != after.map(|n| &n.interactions),
        ),
    ];
    for (field, changed) in fields {
        if changed && before.is_some() && after.is_some() {
            keys.push(PropKey::new(field));
        }
    }
    keys
}
