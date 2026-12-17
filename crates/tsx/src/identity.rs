//! Identity for text that markup writes without an element.

use crate::draft::NodeDraft;
use delight_protocol::NodeId;
use std::collections::{HashMap, HashSet};

/// Gives parsed text without a `data-id` the identity of the stored text at
/// the same place.
///
/// Text written straight inside an element, such as `Current plan` in
/// `<CardTitle data-id="…">Current plan</CardTitle>`, has no tag to carry a
/// `data-id`. When its parent keeps its identity and the stored parent has
/// text at the same position among its children, the parsed text takes that
/// text node's ID, so a read followed by an unchanged write keeps every ID.
///
/// `existing` is the stored subtree as [`crate::Tree::to_drafts`] gives it;
/// `parsed` is the new markup. Top-level drafts are matched by position too.
/// IDs already written in `parsed` are never given to a second node.
pub fn adopt_text_ids(parsed: &mut [NodeDraft], existing: &[NodeDraft]) {
    let mut taken: HashSet<NodeId> = parsed.iter().flat_map(NodeDraft::ids).cloned().collect();
    let mut by_id = HashMap::new();
    for draft in existing {
        index(draft, &mut by_id);
    }
    adopt(parsed, existing, &by_id, &mut taken);
}

fn index<'e>(draft: &'e NodeDraft, by_id: &mut HashMap<&'e NodeId, &'e NodeDraft>) {
    if let Some(id) = &draft.id {
        by_id.insert(id, draft);
    }
    for child in &draft.children {
        index(child, by_id);
    }
}

fn adopt<'e>(
    parsed: &mut [NodeDraft],
    existing: &'e [NodeDraft],
    by_id: &HashMap<&'e NodeId, &'e NodeDraft>,
    taken: &mut HashSet<NodeId>,
) {
    for (position, draft) in parsed.iter_mut().enumerate() {
        if draft.id.is_none()
            && draft.is_bare_text()
            && let Some(old) = existing.get(position)
            && old.is_bare_text()
            && let Some(id) = &old.id
            && !taken.contains(id)
        {
            taken.insert(id.clone());
            draft.id = Some(id.clone());
        }
        let old_children: &'e [NodeDraft] = draft
            .id
            .as_ref()
            .and_then(|id| by_id.get(id).copied())
            .map_or(&[][..], |old| old.children.as_slice());
        adopt(&mut draft.children, old_children, by_id, taken);
    }
}
