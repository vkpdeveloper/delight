//! The stand-in's project document, in memory, with atomic batches.
//!
//! A batch applies its ops in place and keeps an undo journal; a failing op
//! or a dry run rolls everything back. The journal also says which records
//! changed, which becomes the patches for viewers.

use super::order;
use crate::util::{now_rfc3339, sha256_hex};
use delight_protocol::{
    Actor, ActorId, Artboard, ArtboardId, CheckNotRun, CheckStatus, CheckSummary, CreatedEntity,
    CurrentRevisions, DesignLink, DryRunReport, EntityKind, ErrorCode, FORMAT_VERSION,
    MAX_LABEL_LEN, MAX_OPS_PER_BATCH, Node, NodeId, NodeKind, Op, OpScope, OperationId, Page,
    PageId, Parent, Position, Project, ProjectId, PropValue, ProtocolError, Revision, WriteRequest,
    WriteResult,
    mcp::{
        ArtboardSummary, FindInput, FindKind, FindOutput, FindResult, OutlineEntry, PageOutline,
        ReadFormat, ReadInput, ReadOutput,
    },
    sync::{ArtboardSnapshot, CursorNode, CursorTarget, OutlineSnapshot},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

/// Operation IDs remembered for replay, per project.
const REPLAYS: usize = 4096;
const MAX_NAME: usize = 200;
const DEFAULT_DEPTH: u32 = 3;
const MAX_READ_NODES: usize = 2000;

type Result<T> = std::result::Result<T, ProtocolError>;

/// What the stand-in keeps in a project file.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub project: Project,
    #[serde(default)]
    pub pages: Vec<Page>,
    #[serde(default)]
    pub artboards: Vec<Artboard>,
    #[serde(default)]
    pub nodes: Vec<Node>,
}

struct Replay {
    digest: String,
    result: WriteResult,
}

pub struct Doc {
    pub project: Project,
    pages: HashMap<PageId, Page>,
    artboards: HashMap<ArtboardId, Artboard>,
    nodes: HashMap<NodeId, Node>,
    by_artboard: HashMap<ArtboardId, HashSet<NodeId>>,
    replays: HashMap<OperationId, Replay>,
    replay_order: VecDeque<OperationId>,
}

/// A node that changed: where it was before, and what it is now.
#[derive(Debug)]
pub struct NodeChange {
    pub id: NodeId,
    pub before: Option<ArtboardId>,
    pub after: Option<Node>,
}

/// Records a committed write changed, in their final state.
#[derive(Debug, Default)]
pub struct Changes {
    pub project: bool,
    pub pages: Vec<(PageId, Option<Page>)>,
    pub artboards: Vec<(ArtboardId, Option<Artboard>)>,
    pub nodes: Vec<NodeChange>,
}

impl Changes {
    pub fn is_empty(&self) -> bool {
        !self.project && self.pages.is_empty() && self.artboards.is_empty() && self.nodes.is_empty()
    }
}

#[derive(Debug)]
pub struct Committed {
    pub result: WriteResult,
    pub changes: Changes,
    /// The first created or changed node that still exists.
    pub cursor: Option<CursorTarget>,
    pub page_id: Option<PageId>,
}

enum Undo {
    Project(Box<Project>),
    Page(PageId, Option<Page>),
    Artboard(ArtboardId, Option<Box<Artboard>>),
    Node(NodeId, Option<Box<Node>>),
}

#[derive(Default)]
struct Txn {
    undo: Vec<Undo>,
    project: bool,
    pages: BTreeSet<PageId>,
    artboards: BTreeSet<ArtboardId>,
    nodes: HashMap<NodeId, Option<ArtboardId>>,
    node_order: Vec<NodeId>,
    created: Vec<CreatedEntity>,
    created_artboards: HashSet<ArtboardId>,
    /// Artboards whose record or nodes changed: their revision goes up.
    content: BTreeSet<ArtboardId>,
    /// Pages, placement or the project changed: the document revision goes up.
    document: bool,
}

fn op_error(index: usize, code: ErrorCode, message: impl Into<String>) -> ProtocolError {
    ProtocolError::new(code, message).with_op_index(index as u32)
}

fn checked_name(index: usize, what: &str, name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME || name.chars().any(char::is_control) {
        return Err(op_error(
            index,
            ErrorCode::InvalidOp,
            format!("A {what} name must be 1 to {MAX_NAME} characters without control characters."),
        ));
    }
    Ok(name.to_string())
}

fn checked_size(index: usize, values: &[f64], positive: bool) -> Result<()> {
    for &value in values {
        if !value.is_finite() || (positive && value <= 0.0) {
            return Err(op_error(
                index,
                ErrorCode::InvalidOp,
                "Positions must be finite numbers and sizes greater than zero.",
            ));
        }
    }
    Ok(())
}

fn unchecked() -> CheckSummary {
    let reason = |what: &str| {
        CheckStatus::Unavailable(CheckNotRun {
            reason: format!("The in-memory stand-in runs no {what} checks."),
        })
    };
    CheckSummary {
        structure: reason("structure"),
        shadcn: reason("shadcn"),
        visual: reason("visual"),
    }
}

/// Order keys for `count` items placed at `position` among `siblings`
/// (sorted by order, not including the items being placed).
fn place(
    index: usize,
    siblings: &[(String, String)],
    position: &Position,
    count: usize,
) -> Result<Vec<String>> {
    let at = match position {
        Position::End => siblings.len(),
        Position::Start => 0,
        Position::Index(p) => (p.index as usize).min(siblings.len()),
        Position::Before(s) | Position::After(s) => {
            let found = siblings.iter().position(|(id, _)| *id == s.sibling_id);
            let Some(found) = found else {
                return Err(op_error(
                    index,
                    ErrorCode::NotFound,
                    format!("No sibling `{}` at that place.", s.sibling_id),
                ));
            };
            if matches!(position, Position::After(_)) {
                found + 1
            } else {
                found
            }
        }
    };
    let mut before = at.checked_sub(1).map(|i| siblings[i].1.clone());
    let after = siblings.get(at).map(|s| s.1.as_str());
    let mut keys = Vec::with_capacity(count);
    for _ in 0..count {
        let key = order::between(before.as_deref(), after);
        before = Some(key.clone());
        keys.push(key);
    }
    Ok(keys)
}

impl Doc {
    pub fn new(name: &str) -> Self {
        let now = now_rfc3339();
        let mut doc = Self::from_saved(Saved {
            project: Project {
                id: ProjectId::generate(),
                name: name.to_string(),
                format_version: FORMAT_VERSION,
                generation: 0,
                document_revision: 1,
                library_revision: 0,
                created_at: now.clone(),
                updated_at: now,
            },
            pages: Vec::new(),
            artboards: Vec::new(),
            nodes: Vec::new(),
        });
        let page = Page {
            id: PageId::generate(),
            name: "Page 1".into(),
            order: order::between(None, None),
        };
        doc.pages.insert(page.id.clone(), page);
        doc
    }

    pub fn from_saved(saved: Saved) -> Self {
        let mut doc = Self {
            project: saved.project,
            pages: saved.pages.into_iter().map(|p| (p.id.clone(), p)).collect(),
            artboards: HashMap::new(),
            nodes: HashMap::new(),
            by_artboard: HashMap::new(),
            replays: HashMap::new(),
            replay_order: VecDeque::new(),
        };
        for artboard in saved.artboards {
            doc.by_artboard.entry(artboard.id.clone()).or_default();
            doc.artboards.insert(artboard.id.clone(), artboard);
        }
        for node in saved.nodes {
            if doc.artboards.contains_key(&node.artboard_id) {
                doc.raw_put_node(node);
            }
        }
        doc
    }

    pub fn saved(&self) -> Saved {
        let mut pages: Vec<Page> = self.pages.values().cloned().collect();
        pages.sort_by(|a, b| a.order.cmp(&b.order));
        let mut artboards: Vec<Artboard> = self.artboards.values().cloned().collect();
        artboards.sort_by(|a, b| a.order.cmp(&b.order));
        let mut nodes: Vec<Node> = self.nodes.values().cloned().collect();
        nodes.sort_by(|a, b| a.id.cmp(&b.id));
        Saved {
            project: self.project.clone(),
            pages,
            artboards,
            nodes,
        }
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    pub fn has_artboard(&self, id: &ArtboardId) -> bool {
        self.artboards.contains_key(id)
    }

    pub fn has_node(&self, id: &NodeId) -> bool {
        self.nodes.contains_key(id)
    }

    pub fn artboard_page(&self, id: &ArtboardId) -> Option<PageId> {
        self.artboards.get(id).map(|a| a.page_id.clone())
    }

    pub fn node_artboard(&self, id: &NodeId) -> Option<ArtboardId> {
        self.nodes.get(id).map(|n| n.artboard_id.clone())
    }

    fn current(&self, artboards: impl IntoIterator<Item = ArtboardId>) -> CurrentRevisions {
        CurrentRevisions {
            generation: self.project.generation,
            document_revision: self.project.document_revision,
            library_revision: self.project.library_revision,
            artboards: artboards
                .into_iter()
                .filter_map(|id| self.artboards.get(&id).map(|a| (id, a.revision)))
                .collect(),
        }
    }

    // ---- reads ----

    fn sorted_pages(&self) -> Vec<&Page> {
        let mut pages: Vec<&Page> = self.pages.values().collect();
        pages.sort_by(|a, b| a.order.cmp(&b.order));
        pages
    }

    fn page_artboards(&self, page: &PageId) -> Vec<&Artboard> {
        let mut artboards: Vec<&Artboard> = self
            .artboards
            .values()
            .filter(|a| &a.page_id == page)
            .collect();
        artboards.sort_by(|a, b| a.order.cmp(&b.order));
        artboards
    }

    /// Children of a node, or the top level of an artboard, in order.
    fn children(&self, artboard: &ArtboardId, parent: Option<&NodeId>) -> Vec<&Node> {
        let mut children: Vec<&Node> = self
            .by_artboard
            .get(artboard)
            .into_iter()
            .flatten()
            .filter_map(|id| self.nodes.get(id))
            .filter(|n| n.parent_id.as_ref() == parent)
            .collect();
        children.sort_by(|a, b| a.order.cmp(&b.order));
        children
    }

    /// A node and everything under it, parents first.
    fn subtree(&self, root: &NodeId) -> Vec<NodeId> {
        let Some(node) = self.nodes.get(root) else {
            return Vec::new();
        };
        let mut out = vec![root.clone()];
        let mut i = 0;
        while i < out.len() {
            let children: Vec<NodeId> = self
                .children(&node.artboard_id, Some(&out[i]))
                .iter()
                .map(|n| n.id.clone())
                .collect();
            out.extend(children);
            i += 1;
        }
        out
    }

    pub fn link(
        &self,
        base: &str,
        page: Option<PageId>,
        artboard: Option<ArtboardId>,
        nodes: Vec<NodeId>,
    ) -> String {
        let mut link = DesignLink::project(self.project.id.clone());
        link.page_id = page;
        link.artboard_id = artboard;
        link.node_ids = nodes;
        format!("{base}{}", link.to_path())
    }

    pub fn outlines(&self, only: Option<&PageId>) -> Vec<PageOutline> {
        self.sorted_pages()
            .into_iter()
            .filter(|p| only.is_none_or(|only| &p.id == only))
            .map(|page| PageOutline {
                page: page.clone(),
                artboards: self
                    .page_artboards(&page.id)
                    .into_iter()
                    .map(|a| ArtboardSummary {
                        id: a.id.clone(),
                        name: a.name.clone(),
                        width: a.width,
                        height: a.height,
                        revision: a.revision,
                        modes: a.modes.clone(),
                        flow: a.flow.clone(),
                    })
                    .collect(),
            })
            .collect()
    }

    pub fn outline_snapshot(&self) -> OutlineSnapshot {
        let pages = self.sorted_pages();
        let artboards = pages
            .iter()
            .flat_map(|p| self.page_artboards(&p.id))
            .cloned()
            .collect();
        OutlineSnapshot {
            project: self.project.clone(),
            pages: pages.into_iter().cloned().collect(),
            artboards,
        }
    }

    pub fn artboard_snapshot(&self, id: &ArtboardId) -> Option<ArtboardSnapshot> {
        let artboard = self.artboards.get(id)?.clone();
        let mut nodes = Vec::new();
        for top in self.children(id, None) {
            nodes.extend(
                self.subtree(&top.id)
                    .iter()
                    .filter_map(|n| self.nodes.get(n).cloned()),
            );
        }
        Some(ArtboardSnapshot { artboard, nodes })
    }

    pub fn read(&self, input: &ReadInput) -> Result<ReadOutput> {
        if input.format == ReadFormat::Tsx {
            return Err(ProtocolError::new(
                ErrorCode::UnsupportedFormat,
                "TSX reads aren't available in this build yet.",
            )
            .with_next_action("Read with `format: \"nodes\"` or `\"outline\"`."));
        }
        let depth = input.depth.unwrap_or(DEFAULT_DEPTH).min(64);
        let mut output = ReadOutput {
            project_id: self.project.id.clone(),
            generation: self.project.generation,
            document_revision: self.project.document_revision,
            library_revision: self.project.library_revision,
            artboard_id: None,
            artboard_revision: None,
            tsx: None,
            nodes: Vec::new(),
            outline: Vec::new(),
            prototype: None,
            truncated: false,
            next_cursor: None,
        };
        let not_found = |what: &str, id: &str| {
            ProtocolError::new(
                ErrorCode::NotFound,
                format!("No {what} `{id}` in this project."),
            )
            .with_next_action("Call `context` or `find` for current IDs.")
        };
        // The roots to walk, at depth 0, and the artboard they belong to.
        let (artboard, roots): (Option<&Artboard>, Vec<&Node>) =
            match (&input.node_id, &input.artboard_id) {
                (Some(node), _) => {
                    let node = self
                        .nodes
                        .get(node)
                        .ok_or_else(|| not_found("node", node.as_str()))?;
                    (self.artboards.get(&node.artboard_id), vec![node])
                }
                (None, Some(id)) => {
                    let artboard = self
                        .artboards
                        .get(id)
                        .ok_or_else(|| not_found("artboard", id.as_str()))?;
                    (Some(artboard), self.children(id, None))
                }
                (None, None) => {
                    if let Some(page) = &input.page_id
                        && !self.pages.contains_key(page)
                    {
                        return Err(not_found("page", page.as_str()));
                    }
                    for page in self.sorted_pages() {
                        if input.page_id.as_ref().is_some_and(|only| only != &page.id) {
                            continue;
                        }
                        let artboards = self.page_artboards(&page.id);
                        output.outline.push(OutlineEntry {
                            id: page.id.to_string(),
                            kind: "page".into(),
                            name: page.name.clone(),
                            depth: 0,
                            child_count: artboards.len() as u32,
                        });
                        for artboard in artboards {
                            output.outline.push(OutlineEntry {
                                id: artboard.id.to_string(),
                                kind: "artboard".into(),
                                name: artboard.name.clone(),
                                depth: 1,
                                child_count: self.children(&artboard.id, None).len() as u32,
                            });
                        }
                    }
                    return Ok(output);
                }
            };
        if let Some(artboard) = artboard {
            output.artboard_id = Some(artboard.id.clone());
            output.artboard_revision = Some(artboard.revision);
        }
        let mut stack: Vec<(&Node, u32)> = roots.into_iter().rev().map(|n| (n, 0)).collect();
        let mut count = 0;
        while let Some((node, level)) = stack.pop() {
            if count >= MAX_READ_NODES {
                output.truncated = true;
                break;
            }
            count += 1;
            let children = self.children(&node.artboard_id, Some(&node.id));
            match input.format {
                ReadFormat::Outline => output.outline.push(OutlineEntry {
                    id: node.id.to_string(),
                    kind: serde_json::to_value(node.kind)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_owned))
                        .unwrap_or_default(),
                    name: node.name.clone(),
                    depth: level,
                    child_count: children.len() as u32,
                }),
                _ => output.nodes.push(node.clone()),
            }
            if level >= depth {
                output.truncated |= !children.is_empty();
                continue;
            }
            stack.extend(children.into_iter().rev().map(|c| (c, level + 1)));
        }
        Ok(output)
    }

    pub fn find(&self, input: &FindInput, base: &str) -> FindOutput {
        let query = input.query.trim().to_lowercase();
        let limit = input.limit.unwrap_or(20).clamp(1, 100) as usize;
        let wants = |kind: FindKind| input.kinds.is_empty() || input.kinds.contains(&kind);
        let matches = |text: &str| !query.is_empty() && text.to_lowercase().contains(&query);
        let mut results = Vec::new();
        for page in self.sorted_pages() {
            if input.page_id.as_ref().is_some_and(|only| only != &page.id) {
                continue;
            }
            if wants(FindKind::Page) && input.artboard_id.is_none() && matches(&page.name) {
                results.push(FindResult {
                    kind: FindKind::Page,
                    id: page.id.to_string(),
                    name: page.name.clone(),
                    page_id: Some(page.id.clone()),
                    page_name: Some(page.name.clone()),
                    artboard_id: None,
                    artboard_name: None,
                    snippet: None,
                    link: self.link(base, Some(page.id.clone()), None, Vec::new()),
                });
            }
            for artboard in self.page_artboards(&page.id) {
                if input
                    .artboard_id
                    .as_ref()
                    .is_some_and(|only| only != &artboard.id)
                {
                    continue;
                }
                let found = |kind, id: String, name: String, snippet, nodes| FindResult {
                    kind,
                    id,
                    name,
                    page_id: Some(page.id.clone()),
                    page_name: Some(page.name.clone()),
                    artboard_id: Some(artboard.id.clone()),
                    artboard_name: Some(artboard.name.clone()),
                    snippet,
                    link: self.link(
                        base,
                        Some(page.id.clone()),
                        Some(artboard.id.clone()),
                        nodes,
                    ),
                };
                if wants(FindKind::Artboard) && matches(&artboard.name) {
                    results.push(found(
                        FindKind::Artboard,
                        artboard.id.to_string(),
                        artboard.name.clone(),
                        None,
                        Vec::new(),
                    ));
                }
                for top in self.children(&artboard.id, None) {
                    for id in self.subtree(&top.id) {
                        let Some(node) = self.nodes.get(&id) else {
                            continue;
                        };
                        if wants(FindKind::Layer) && matches(&node.name) {
                            results.push(found(
                                FindKind::Layer,
                                node.id.to_string(),
                                node.name.clone(),
                                None,
                                vec![node.id.clone()],
                            ));
                        }
                        let text =
                            match node.props.get(&delight_protocol::PropKey("content".into())) {
                                Some(PropValue::String(s)) if node.kind == NodeKind::Text => {
                                    Some(&s.value)
                                }
                                _ => None,
                            };
                        if wants(FindKind::Text)
                            && let Some(text) = text
                            && matches(text)
                        {
                            results.push(found(
                                FindKind::Text,
                                node.id.to_string(),
                                node.name.clone(),
                                Some(text.chars().take(120).collect()),
                                vec![node.id.clone()],
                            ));
                        }
                    }
                }
            }
        }
        results.truncate(limit);
        FindOutput {
            results,
            next_cursor: None,
        }
    }

    // ---- writes ----

    fn raw_put_node(&mut self, node: Node) {
        if let Some(old) = self.nodes.get(&node.id)
            && old.artboard_id != node.artboard_id
            && let Some(set) = self.by_artboard.get_mut(&old.artboard_id)
        {
            set.remove(&node.id);
        }
        self.by_artboard
            .entry(node.artboard_id.clone())
            .or_default()
            .insert(node.id.clone());
        self.nodes.insert(node.id.clone(), node);
    }

    fn raw_remove_node(&mut self, id: &NodeId) -> Option<Node> {
        let node = self.nodes.remove(id)?;
        if let Some(set) = self.by_artboard.get_mut(&node.artboard_id) {
            set.remove(id);
        }
        Some(node)
    }

    fn touch_project(&mut self, t: &mut Txn) {
        if !t.project {
            t.project = true;
            t.undo.push(Undo::Project(Box::new(self.project.clone())));
        }
        t.document = true;
    }

    fn put_page(&mut self, t: &mut Txn, page: Page) {
        if t.pages.insert(page.id.clone()) {
            t.undo.push(Undo::Page(
                page.id.clone(),
                self.pages.get(&page.id).cloned(),
            ));
        }
        t.document = true;
        self.pages.insert(page.id.clone(), page);
    }

    fn drop_page(&mut self, t: &mut Txn, id: &PageId) {
        if t.pages.insert(id.clone()) {
            t.undo
                .push(Undo::Page(id.clone(), self.pages.get(id).cloned()));
        }
        t.document = true;
        self.pages.remove(id);
    }

    fn put_artboard(&mut self, t: &mut Txn, artboard: Artboard, placement: bool) {
        if t.artboards.insert(artboard.id.clone()) {
            t.undo.push(Undo::Artboard(
                artboard.id.clone(),
                self.artboards.get(&artboard.id).cloned().map(Box::new),
            ));
        }
        t.document |= placement;
        t.content.insert(artboard.id.clone());
        self.by_artboard.entry(artboard.id.clone()).or_default();
        self.artboards.insert(artboard.id.clone(), artboard);
    }

    fn drop_artboard(&mut self, t: &mut Txn, id: &ArtboardId) {
        let tops: Vec<NodeId> = self
            .children(id, None)
            .iter()
            .map(|n| n.id.clone())
            .collect();
        for top in tops {
            self.drop_subtree(t, &top);
        }
        if t.artboards.insert(id.clone()) {
            t.undo.push(Undo::Artboard(
                id.clone(),
                self.artboards.get(id).cloned().map(Box::new),
            ));
        }
        t.document = true;
        t.content.remove(id);
        self.artboards.remove(id);
        self.by_artboard.remove(id);
    }

    fn note_node(&mut self, t: &mut Txn, id: &NodeId) {
        if !t.nodes.contains_key(id) {
            let before = self.nodes.get(id).cloned();
            t.nodes
                .insert(id.clone(), before.as_ref().map(|n| n.artboard_id.clone()));
            t.node_order.push(id.clone());
            t.undo.push(Undo::Node(id.clone(), before.map(Box::new)));
        }
    }

    fn put_node(&mut self, t: &mut Txn, mut node: Node, actor: &ActorId) {
        self.note_node(t, &node.id);
        if let Some(old) = self.nodes.get(&node.id) {
            t.content.insert(old.artboard_id.clone());
        }
        t.content.insert(node.artboard_id.clone());
        node.last_edited_by = Some(actor.clone());
        node.last_edited_revision = self.next_revision(t, &node.artboard_id);
        self.raw_put_node(node);
    }

    fn drop_subtree(&mut self, t: &mut Txn, root: &NodeId) {
        for id in self.subtree(root).into_iter().rev() {
            self.note_node(t, &id);
            if let Some(node) = self.raw_remove_node(&id) {
                t.content.insert(node.artboard_id);
            }
        }
    }

    fn next_revision(&self, t: &Txn, artboard: &ArtboardId) -> Revision {
        if t.created_artboards.contains(artboard) {
            1
        } else {
            self.artboards.get(artboard).map_or(1, |a| a.revision + 1)
        }
    }

    fn rollback(&mut self, t: Txn) {
        for undo in t.undo.into_iter().rev() {
            match undo {
                Undo::Project(project) => self.project = *project,
                Undo::Page(id, page) => match page {
                    Some(page) => {
                        self.pages.insert(id, page);
                    }
                    None => {
                        self.pages.remove(&id);
                    }
                },
                Undo::Artboard(id, artboard) => match artboard {
                    Some(artboard) => {
                        self.by_artboard.entry(id.clone()).or_default();
                        self.artboards.insert(id, *artboard);
                    }
                    None => {
                        self.artboards.remove(&id);
                        self.by_artboard.remove(&id);
                    }
                },
                Undo::Node(id, node) => match node {
                    Some(node) => self.raw_put_node(*node),
                    None => {
                        self.raw_remove_node(&id);
                    }
                },
            }
        }
    }

    /// Checks the revision an op on `artboard`'s content needs.
    fn expect_artboard(
        &self,
        t: &Txn,
        index: usize,
        request: &WriteRequest,
        artboard: &ArtboardId,
    ) -> Result<()> {
        if t.created_artboards.contains(artboard) {
            return Ok(());
        }
        let Some(current) = self.artboards.get(artboard) else {
            return Err(op_error(
                index,
                ErrorCode::NotFound,
                format!("No artboard `{artboard}` in this project."),
            ));
        };
        match request.expect.artboards.get(artboard) {
            Some(&expected) if expected == current.revision => Ok(()),
            Some(_) => Err(self.stale(Some(artboard.clone())).with_op_index(index as u32)),
            None => Err(op_error(
                index,
                ErrorCode::InvalidRequest,
                format!("This op changes artboard `{artboard}`, so `expect.artboards` must name its revision."),
            )
            .with_path(format!("expect.artboards.{artboard}"))
            .with_next_action("Read the artboard and pass the revision you read.")),
        }
    }

    fn stale(&self, artboard: Option<ArtboardId>) -> ProtocolError {
        ProtocolError::new(
            ErrorCode::StaleRevision,
            "The project changed since you read it.",
        )
        .with_current(self.current(artboard))
        .with_next_action("Read again, rebase your change on what's there now and retry with the current revisions.")
    }

    fn locked(&self, index: usize, artboard: &ArtboardId) -> Result<()> {
        if self.artboards.get(artboard).is_some_and(|a| a.locked) {
            return Err(op_error(
                index,
                ErrorCode::Locked,
                format!("Artboard `{artboard}` is locked."),
            ));
        }
        Ok(())
    }

    fn node_in(&self, index: usize, id: &NodeId) -> Result<Node> {
        self.nodes.get(id).cloned().ok_or_else(|| {
            op_error(
                index,
                ErrorCode::NotFound,
                format!("No node `{id}` in this project."),
            )
        })
    }

    fn sibling_keys(
        &self,
        artboard: &ArtboardId,
        parent: Option<&NodeId>,
        skip: &HashSet<NodeId>,
    ) -> Vec<(String, String)> {
        self.children(artboard, parent)
            .into_iter()
            .filter(|n| !skip.contains(&n.id))
            .map(|n| (n.id.to_string(), n.order.clone()))
            .collect()
    }

    fn check_parent(&self, index: usize, parent: &Parent) -> Result<()> {
        if !self.artboards.contains_key(&parent.artboard_id) {
            return Err(op_error(
                index,
                ErrorCode::NotFound,
                format!("No artboard `{}` in this project.", parent.artboard_id),
            ));
        }
        if let Some(node) = &parent.node_id {
            let found = self.node_in(index, node)?;
            if found.artboard_id != parent.artboard_id {
                return Err(op_error(
                    index,
                    ErrorCode::InvalidOp,
                    format!("Node `{node}` isn't on artboard `{}`.", parent.artboard_id),
                ));
            }
        }
        Ok(())
    }

    fn apply_op(
        &mut self,
        t: &mut Txn,
        index: usize,
        request: &WriteRequest,
        op: &Op,
        actor: &ActorId,
    ) -> Result<()> {
        let fresh_id = |given: Option<&str>, valid: bool, exists: bool| -> Result<()> {
            if given.is_some() && !valid {
                return Err(op_error(
                    index,
                    ErrorCode::InvalidOp,
                    "That ID isn't well formed.",
                ));
            }
            if exists {
                return Err(op_error(
                    index,
                    ErrorCode::Conflict,
                    "That ID is already in use.",
                ));
            }
            Ok(())
        };
        match op {
            Op::CreatePage(op) => {
                let id = op.id.clone().unwrap_or_else(PageId::generate);
                fresh_id(
                    op.id.as_ref().map(|i| i.as_str()),
                    id.is_valid(),
                    self.pages.contains_key(&id),
                )?;
                let name = checked_name(index, "page", &op.name)?;
                let siblings: Vec<(String, String)> = self
                    .sorted_pages()
                    .iter()
                    .map(|p| (p.id.to_string(), p.order.clone()))
                    .collect();
                let order = place(index, &siblings, &op.position, 1)?.remove(0);
                t.created.push(CreatedEntity {
                    kind: EntityKind::Page,
                    id: id.to_string(),
                });
                self.put_page(t, Page { id, name, order });
            }
            Op::RenamePage(op) => {
                let mut page = self.pages.get(&op.page_id).cloned().ok_or_else(|| {
                    op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No page `{}`.", op.page_id),
                    )
                })?;
                page.name = checked_name(index, "page", &op.name)?;
                self.put_page(t, page);
            }
            Op::DeletePage(op) => {
                if !self.pages.contains_key(&op.page_id) {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No page `{}`.", op.page_id),
                    ));
                }
                if self.pages.len() == 1 {
                    return Err(op_error(
                        index,
                        ErrorCode::InvalidOp,
                        "A project keeps at least one page.",
                    ));
                }
                let artboards: Vec<ArtboardId> = self
                    .page_artboards(&op.page_id)
                    .iter()
                    .map(|a| a.id.clone())
                    .collect();
                for artboard in artboards {
                    self.drop_artboard(t, &artboard);
                }
                self.drop_page(t, &op.page_id);
            }
            Op::RenameProject(op) => {
                let name = checked_name(index, "project", &op.name)?;
                self.touch_project(t);
                self.project.name = name;
            }
            Op::CreateArtboard(op) => {
                if !self.pages.contains_key(&op.page_id) {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No page `{}`.", op.page_id),
                    ));
                }
                let id = op.id.clone().unwrap_or_else(ArtboardId::generate);
                fresh_id(
                    op.id.as_ref().map(|i| i.as_str()),
                    id.is_valid(),
                    self.artboards.contains_key(&id),
                )?;
                checked_size(index, &[op.x, op.y], false)?;
                checked_size(index, &[op.width, op.height], true)?;
                let name = checked_name(index, "artboard", &op.name)?;
                let last = self
                    .page_artboards(&op.page_id)
                    .last()
                    .map(|a| a.order.clone());
                t.created_artboards.insert(id.clone());
                t.created.push(CreatedEntity {
                    kind: EntityKind::Artboard,
                    id: id.to_string(),
                });
                let artboard = Artboard {
                    id,
                    page_id: op.page_id.clone(),
                    name,
                    order: order::between(last.as_deref(), None),
                    x: op.x,
                    y: op.y,
                    width: op.width,
                    height: op.height,
                    revision: 1,
                    modes: op.modes.clone(),
                    locked: false,
                    last_edited_by: Some(actor.clone()),
                    flow: None,
                };
                self.put_artboard(t, artboard, true);
            }
            Op::UpdateArtboard(op) => {
                self.expect_artboard(t, index, request, &op.artboard_id)?;
                let mut artboard =
                    self.artboards
                        .get(&op.artboard_id)
                        .cloned()
                        .ok_or_else(|| {
                            op_error(
                                index,
                                ErrorCode::NotFound,
                                format!("No artboard `{}`.", op.artboard_id),
                            )
                        })?;
                if artboard.locked && op.locked != Some(false) {
                    return Err(op_error(
                        index,
                        ErrorCode::Locked,
                        format!("Artboard `{}` is locked.", artboard.id),
                    ));
                }
                if let Some(name) = &op.name {
                    artboard.name = checked_name(index, "artboard", name)?;
                }
                checked_size(index, &[op.x.unwrap_or(0.0), op.y.unwrap_or(0.0)], false)?;
                checked_size(
                    index,
                    &[op.width.unwrap_or(1.0), op.height.unwrap_or(1.0)],
                    true,
                )?;
                artboard.x = op.x.unwrap_or(artboard.x);
                artboard.y = op.y.unwrap_or(artboard.y);
                artboard.width = op.width.unwrap_or(artboard.width);
                artboard.height = op.height.unwrap_or(artboard.height);
                if let Some(modes) = &op.modes {
                    artboard.modes = modes.clone();
                }
                if let Some(locked) = op.locked {
                    artboard.locked = locked;
                }
                if let Some(flow) = &op.flow {
                    artboard.flow = Some(flow.clone());
                }
                if op.remove_flow {
                    artboard.flow = None;
                }
                artboard.last_edited_by = Some(actor.clone());
                self.put_artboard(t, artboard, true);
            }
            Op::DeleteArtboard(op) => {
                if !self.artboards.contains_key(&op.artboard_id) {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No artboard `{}`.", op.artboard_id),
                    ));
                }
                self.locked(index, &op.artboard_id)?;
                self.drop_artboard(t, &op.artboard_id);
            }
            Op::InsertNodes(op) => {
                self.check_parent(index, &op.parent)?;
                let artboard = op.parent.artboard_id.clone();
                self.expect_artboard(t, index, request, &artboard)?;
                self.locked(index, &artboard)?;
                if op.nodes.is_empty() {
                    return Err(op_error(index, ErrorCode::InvalidOp, "`nodes` is empty."));
                }
                let mut ids = Vec::with_capacity(op.nodes.len());
                let mut in_batch: HashSet<NodeId> = HashSet::new();
                for new in &op.nodes {
                    let id = new.id.clone().unwrap_or_else(NodeId::generate);
                    fresh_id(
                        new.id.as_ref().map(|i| i.as_str()),
                        id.is_valid(),
                        self.nodes.contains_key(&id) || in_batch.contains(&id),
                    )?;
                    if let Some(parent) = &new.parent_id
                        && !in_batch.contains(parent)
                    {
                        return Err(op_error(
                            index,
                            ErrorCode::InvalidOp,
                            format!("`parentId` `{parent}` must name an earlier node in this op."),
                        ));
                    }
                    in_batch.insert(id.clone());
                    ids.push(id);
                }
                let tops = op.nodes.iter().filter(|n| n.parent_id.is_none()).count();
                let siblings =
                    self.sibling_keys(&artboard, op.parent.node_id.as_ref(), &HashSet::new());
                let mut top_keys = place(index, &siblings, &op.position, tops)?.into_iter();
                let mut last_child: HashMap<NodeId, String> = HashMap::new();
                for (new, id) in op.nodes.iter().zip(ids) {
                    let name = checked_name(index, "layer", &new.name)?;
                    let (parent_id, order) = match &new.parent_id {
                        None => (
                            op.parent.node_id.clone(),
                            top_keys
                                .next()
                                .unwrap_or_else(|| order::between(None, None)),
                        ),
                        Some(parent) => {
                            let key =
                                order::between(last_child.get(parent).map(String::as_str), None);
                            last_child.insert(parent.clone(), key.clone());
                            (Some(parent.clone()), key)
                        }
                    };
                    t.created.push(CreatedEntity {
                        kind: EntityKind::Node,
                        id: id.to_string(),
                    });
                    let node = Node {
                        id,
                        artboard_id: artboard.clone(),
                        parent_id,
                        order,
                        kind: new.kind,
                        name,
                        visible: true,
                        locked: false,
                        props: new.props.clone(),
                        instance: new.instance.clone(),
                        slot: new.slot.clone(),
                        last_edited_by: None,
                        last_edited_revision: 0,
                        interactions: new
                            .interactions
                            .iter()
                            .map(delight_protocol::Interaction::normalized)
                            .collect(),
                    };
                    self.put_node(t, node, actor);
                }
            }
            Op::PatchNode(op) => {
                let mut node = self.node_in(index, &op.node_id)?;
                self.expect_artboard(t, index, request, &node.artboard_id)?;
                self.locked(index, &node.artboard_id)?;
                if node.locked
                    && op.locked != Some(false)
                    && (!op.set.is_empty()
                        || !op.unset.is_empty()
                        || op.name.is_some()
                        || op.interactions.is_some())
                {
                    return Err(op_error(
                        index,
                        ErrorCode::Locked,
                        format!("Node `{}` is locked.", node.id),
                    ));
                }
                if let Some(name) = &op.name {
                    node.name = checked_name(index, "layer", name)?;
                }
                if let Some(visible) = op.visible {
                    node.visible = visible;
                }
                if let Some(locked) = op.locked {
                    node.locked = locked;
                }
                for key in &op.unset {
                    node.props.remove(key);
                }
                for (key, value) in &op.set {
                    node.props.insert(key.clone(), value.clone());
                }
                if let Some(interactions) = &op.interactions {
                    node.interactions = interactions
                        .iter()
                        .map(delight_protocol::Interaction::normalized)
                        .collect();
                }
                self.put_node(t, node, actor);
            }
            Op::MoveNodes(op) => {
                if op.node_ids.is_empty() {
                    return Err(op_error(index, ErrorCode::InvalidOp, "`nodeIds` is empty."));
                }
                self.check_parent(index, &op.parent)?;
                let target = op.parent.artboard_id.clone();
                self.expect_artboard(t, index, request, &target)?;
                self.locked(index, &target)?;
                let moving: HashSet<NodeId> = op.node_ids.iter().cloned().collect();
                for id in &op.node_ids {
                    let node = self.node_in(index, id)?;
                    self.expect_artboard(t, index, request, &node.artboard_id)?;
                    self.locked(index, &node.artboard_id)?;
                }
                if let Some(parent) = &op.parent.node_id {
                    let mut cursor = Some(parent.clone());
                    while let Some(id) = cursor {
                        if moving.contains(&id) {
                            return Err(op_error(
                                index,
                                ErrorCode::InvalidOp,
                                "A node can't move into itself or its own children.",
                            ));
                        }
                        cursor = self.nodes.get(&id).and_then(|n| n.parent_id.clone());
                    }
                }
                let siblings = self.sibling_keys(&target, op.parent.node_id.as_ref(), &moving);
                let keys = place(index, &siblings, &op.position, op.node_ids.len())?;
                for (id, key) in op.node_ids.iter().zip(keys) {
                    let mut node = self.node_in(index, id)?;
                    let moved_artboard = node.artboard_id != target;
                    let subtree = if moved_artboard {
                        self.subtree(id)
                    } else {
                        Vec::new()
                    };
                    node.artboard_id = target.clone();
                    node.parent_id = op.parent.node_id.clone();
                    node.order = key;
                    self.put_node(t, node, actor);
                    for child in subtree.into_iter().skip(1) {
                        if let Some(mut child) = self.nodes.get(&child).cloned() {
                            child.artboard_id = target.clone();
                            self.put_node(t, child, actor);
                        }
                    }
                }
            }
            Op::DeleteNodes(op) => {
                for id in &op.node_ids {
                    // Already gone with an earlier node in this op.
                    if t.nodes.contains_key(id) && !self.nodes.contains_key(id) {
                        continue;
                    }
                    let node = self.node_in(index, id)?;
                    self.expect_artboard(t, index, request, &node.artboard_id)?;
                    self.locked(index, &node.artboard_id)?;
                    self.drop_subtree(t, id);
                }
            }
            other => {
                let name = serde_json::to_value(other)
                    .ok()
                    .and_then(|v| v.get("op").and_then(|o| o.as_str()).map(str::to_owned))
                    .unwrap_or_default();
                return Err(op_error(
                    index,
                    ErrorCode::InvalidOp,
                    format!("`{name}` isn't available in this build yet."),
                )
                .with_next_action("Use insertNodes, patchNode, moveNodes, deleteNodes and the page and artboard ops for now."));
            }
        }
        Ok(())
    }

    fn digest(request: &WriteRequest) -> String {
        let content = serde_json::json!({
            "projectId": request.project_id,
            "expect": request.expect,
            "ops": request.ops,
            "dryRun": request.dry_run,
            "label": request.label,
        });
        sha256_hex(&content.to_string())
    }

    fn validate(&self, request: &WriteRequest) -> Result<()> {
        if request.project_id != self.project.id {
            return Err(ProtocolError::new(
                ErrorCode::InvalidRequest,
                "The request names another project.",
            ));
        }
        if !request.operation_id.is_valid() {
            return Err(ProtocolError::new(
                ErrorCode::InvalidRequest,
                "`operationId` must be 1 to 128 characters from A-Z, a-z, 0-9, `.`, `_`, `:` and `-`.",
            )
            .with_path("operationId"));
        }
        if request.ops.is_empty() {
            return Err(
                ProtocolError::new(ErrorCode::InvalidRequest, "The batch has no ops.")
                    .with_path("ops"),
            );
        }
        if request.ops.len() > MAX_OPS_PER_BATCH {
            return Err(ProtocolError::new(
                ErrorCode::PayloadTooLarge,
                format!("A batch holds at most {MAX_OPS_PER_BATCH} ops."),
            )
            .with_next_action("Split the change into several writes."));
        }
        if let Some(label) = &request.label
            && label.chars().count() > MAX_LABEL_LEN
        {
            return Err(ProtocolError::new(
                ErrorCode::InvalidRequest,
                format!("`label` is at most {MAX_LABEL_LEN} characters."),
            )
            .with_path("label"));
        }
        if request.expect.generation != self.project.generation {
            return Err(ProtocolError::new(
                ErrorCode::StaleGeneration,
                "The project was restored since you read it.",
            )
            .with_current(self.current(None))
            .with_next_action(
                "Call `context` again and redo your change against the restored project.",
            ));
        }
        for (id, &revision) in &request.expect.artboards {
            if self
                .artboards
                .get(id)
                .is_none_or(|a| a.revision != revision)
            {
                return Err(ProtocolError::new(
                    ErrorCode::StaleRevision,
                    format!("Artboard `{id}` changed or was deleted since you read it."),
                )
                .with_path(format!("expect.artboards.{id}"))
                .with_current(self.current(request.expect.artboards.keys().cloned()))
                .with_next_action(
                    "Read again, rebase your change and retry with the current revisions.",
                ));
            }
        }
        let document = request.ops.iter().any(|op| op.scope() == OpScope::Document);
        if document {
            match request.expect.document {
                Some(revision) if revision == self.project.document_revision => {}
                Some(_) => return Err(self.stale(None).with_path("expect.document")),
                None => {
                    return Err(ProtocolError::new(
                        ErrorCode::InvalidRequest,
                        "Page, artboard and project ops need `expect.document`.",
                    )
                    .with_path("expect.document")
                    .with_next_action(
                        "Pass the `documentRevision` from `context`, `canvas` or `read`.",
                    ));
                }
            }
        }
        if let Some(library) = request.expect.library
            && library != self.project.library_revision
        {
            return Err(self.stale(None).with_path("expect.library"));
        }
        Ok(())
    }

    /// Applies a batch for `actor`. Nothing changes unless every op applies.
    pub fn apply(
        &mut self,
        request: &WriteRequest,
        actor: &Actor,
        base: &str,
    ) -> Result<Committed> {
        let digest = Self::digest(request);
        if let Some(replay) = self.replays.get(&request.operation_id) {
            if replay.digest != digest {
                return Err(ProtocolError::new(
                    ErrorCode::OperationIdReused,
                    "This operation ID was already used for a different change.",
                )
                .with_path("operationId")
                .with_next_action("Use a new operation ID for a new change."));
            }
            let mut result = replay.result.clone();
            result.replayed = true;
            return Ok(Committed {
                result,
                changes: Changes::default(),
                cursor: None,
                page_id: None,
            });
        }
        self.validate(request)?;

        let mut t = Txn::default();
        for (index, op) in request.ops.iter().enumerate() {
            if let Err(err) = self.apply_op(&mut t, index, request, op, &actor.id) {
                self.rollback(t);
                return Err(err);
            }
        }

        // Where the change landed: the first created or changed node, else
        // the first changed artboard.
        let first_node = t.node_order.iter().find_map(|id| {
            self.nodes
                .get(id)
                .map(|n| (n.artboard_id.clone(), n.id.clone()))
        });
        let focus_artboard = first_node.as_ref().map(|(a, _)| a.clone()).or_else(|| {
            t.content
                .iter()
                .find(|a| self.artboards.contains_key(*a))
                .cloned()
        });
        let page_id = focus_artboard
            .as_ref()
            .and_then(|a| self.artboard_page(a))
            .or_else(|| {
                t.pages
                    .iter()
                    .find(|p| self.pages.contains_key(*p))
                    .cloned()
            });
        let link = self.link(
            base,
            page_id.clone(),
            focus_artboard.clone(),
            first_node.iter().map(|(_, n)| n.clone()).collect(),
        );

        if request.dry_run {
            let affected: Vec<ArtboardId> = t.content.iter().cloned().collect();
            let created = std::mem::take(&mut t.created);
            self.rollback(t);
            return Ok(Committed {
                result: WriteResult {
                    project_id: self.project.id.clone(),
                    operation_id: request.operation_id.clone(),
                    actor_id: actor.id.clone(),
                    generation: self.project.generation,
                    document_revision: self.project.document_revision,
                    library_revision: self.project.library_revision,
                    artboards: self.current(affected.iter().cloned()).artboards,
                    created,
                    checks: unchecked(),
                    replayed: false,
                    link,
                    dry_run: Some(DryRunReport {
                        affected_definitions: Vec::new(),
                        affected_variables: Vec::new(),
                        affected_artboards: affected,
                        affected_instances: 0,
                        likely_conflicts: Vec::new(),
                    }),
                },
                changes: Changes::default(),
                cursor: None,
                page_id: None,
            });
        }

        // Bump revisions once per write.
        let mut artboards = BTreeMap::new();
        for id in &t.content {
            if let Some(artboard) = self.artboards.get_mut(id) {
                if !t.created_artboards.contains(id) {
                    artboard.revision += 1;
                }
                artboards.insert(id.clone(), artboard.revision);
            }
        }
        if t.document {
            self.project.document_revision += 1;
        }
        self.project.updated_at = now_rfc3339();

        let changes = Changes {
            project: t.document,
            pages: t
                .pages
                .iter()
                .map(|id| (id.clone(), self.pages.get(id).cloned()))
                .collect(),
            artboards: t
                .artboards
                .iter()
                .chain(t.content.iter().filter(|a| !t.artboards.contains(*a)))
                .map(|id| (id.clone(), self.artboards.get(id).cloned()))
                .collect(),
            nodes: t
                .node_order
                .iter()
                .map(|id| NodeChange {
                    id: id.clone(),
                    before: t.nodes.get(id).cloned().flatten(),
                    after: self.nodes.get(id).cloned(),
                })
                .collect(),
        };
        let result = WriteResult {
            project_id: self.project.id.clone(),
            operation_id: request.operation_id.clone(),
            actor_id: actor.id.clone(),
            generation: self.project.generation,
            document_revision: self.project.document_revision,
            library_revision: self.project.library_revision,
            artboards,
            created: t.created,
            checks: unchecked(),
            replayed: false,
            link,
            dry_run: None,
        };
        self.remember(request.operation_id.clone(), digest, result.clone());
        Ok(Committed {
            result,
            changes,
            cursor: first_node.map(|(artboard_id, node_id)| {
                CursorTarget::Node(CursorNode {
                    artboard_id,
                    node_id,
                })
            }),
            page_id,
        })
    }

    fn remember(&mut self, id: OperationId, digest: String, result: WriteResult) {
        if self.replay_order.len() >= REPLAYS
            && let Some(oldest) = self.replay_order.pop_front()
        {
            self.replays.remove(&oldest);
        }
        self.replay_order.push_back(id.clone());
        self.replays.insert(id, Replay { digest, result });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::{
        ActorKind, CreateArtboard, DeleteNodes, Expectations, InsertNodes, MoveNodes, NewNode,
        PatchNode, PropKey, StringValue,
    };

    fn person() -> Actor {
        Actor {
            id: ActorId::generate(),
            kind: ActorKind::Person,
            display_name: "Ada".into(),
            color: "#5452D1".into(),
            agent: None,
        }
    }

    fn request(doc: &Doc, ops: Vec<Op>, artboards: &[(&ArtboardId, Revision)]) -> WriteRequest {
        WriteRequest {
            project_id: doc.project.id.clone(),
            operation_id: OperationId::generate(),
            expect: Expectations {
                generation: 0,
                artboards: artboards.iter().map(|(a, r)| ((*a).clone(), *r)).collect(),
                library: None,
                document: Some(doc.project.document_revision),
            },
            ops,
            dry_run: false,
            label: Some("Testing".into()),
        }
    }

    fn new_node(name: &str, kind: NodeKind) -> NewNode {
        NewNode {
            id: None,
            parent_id: None,
            kind,
            name: name.into(),
            props: BTreeMap::new(),
            instance: None,
            slot: None,
            interactions: Vec::new(),
        }
    }

    fn setup() -> (Doc, Actor, ArtboardId) {
        let mut doc = Doc::new("Atom");
        let actor = person();
        let page = doc.sorted_pages()[0].id.clone();
        let create = request(
            &doc,
            vec![Op::CreateArtboard(CreateArtboard {
                id: None,
                page_id: page,
                name: "Profile".into(),
                x: 0.0,
                y: 0.0,
                width: 390.0,
                height: 844.0,
                modes: BTreeMap::new(),
            })],
            &[],
        );
        let committed = doc.apply(&create, &actor, "").unwrap();
        let artboard = ArtboardId(committed.result.created[0].id.clone());
        (doc, actor, artboard)
    }

    #[test]
    fn writes_bump_revisions_and_replay() {
        let (mut doc, actor, artboard) = setup();
        assert_eq!(doc.project.document_revision, 2);
        let mut text = new_node("Title", NodeKind::Text);
        text.props.insert(
            PropKey("content".into()),
            PropValue::String(StringValue {
                value: "Hello there".into(),
            }),
        );
        let write = request(
            &doc,
            vec![Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: artboard.clone(),
                    node_id: None,
                },
                position: Position::End,
                nodes: vec![new_node("Card", NodeKind::Frame), text],
            })],
            &[(&artboard, 1)],
        );
        let committed = doc.apply(&write, &actor, "http://x").unwrap();
        assert_eq!(committed.result.artboards[&artboard], 2);
        assert_eq!(committed.result.created.len(), 2);
        assert!(committed.result.link.contains("node=n_"));
        assert!(matches!(committed.cursor, Some(CursorTarget::Node(_))));
        assert_eq!(committed.changes.nodes.len(), 2);
        let again = doc.apply(&write, &actor, "http://x").unwrap();
        assert!(again.result.replayed);
        assert_eq!(doc.node_count(), 2);
        let mut reused = write.clone();
        reused.label = Some("Different".into());
        assert_eq!(
            doc.apply(&reused, &actor, "").unwrap_err().code,
            ErrorCode::OperationIdReused
        );
        let found = doc.find(
            &FindInput {
                project_id: doc.project.id.clone(),
                query: "hello".into(),
                kinds: vec![],
                page_id: None,
                artboard_id: None,
                limit: None,
                cursor: None,
            },
            "",
        );
        assert_eq!(found.results.len(), 1);
        assert_eq!(found.results[0].kind, FindKind::Text);
    }

    #[test]
    fn stale_and_failing_batches_change_nothing() {
        let (mut doc, actor, artboard) = setup();
        let stale = request(
            &doc,
            vec![Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: artboard.clone(),
                    node_id: None,
                },
                position: Position::End,
                nodes: vec![new_node("Card", NodeKind::Frame)],
            })],
            &[(&artboard, 7)],
        );
        let err = doc.apply(&stale, &actor, "").unwrap_err();
        assert_eq!(err.code, ErrorCode::StaleRevision);
        assert_eq!(
            err.details.current.as_ref().unwrap().artboards[&artboard],
            1
        );

        let missing = NodeId::generate();
        let partly = request(
            &doc,
            vec![
                Op::InsertNodes(InsertNodes {
                    parent: Parent {
                        artboard_id: artboard.clone(),
                        node_id: None,
                    },
                    position: Position::End,
                    nodes: vec![new_node("Card", NodeKind::Frame)],
                }),
                Op::PatchNode(PatchNode {
                    node_id: missing,
                    name: Some("x".into()),
                    visible: None,
                    locked: None,
                    set: BTreeMap::new(),
                    unset: vec![],
                    interactions: None,
                }),
            ],
            &[(&artboard, 1)],
        );
        let err = doc.apply(&partly, &actor, "").unwrap_err();
        assert_eq!(err.code, ErrorCode::NotFound);
        assert_eq!(err.details.op_index, Some(1));
        assert_eq!(doc.node_count(), 0);
        assert_eq!(doc.artboards[&artboard].revision, 1);
    }

    #[test]
    fn moves_and_deletes_subtrees_and_reads_depth() {
        let (mut doc, actor, artboard) = setup();
        let mut child = new_node("Label", NodeKind::Text);
        let parent_id = NodeId::generate();
        let mut parent = new_node("Card", NodeKind::Frame);
        parent.id = Some(parent_id.clone());
        child.parent_id = Some(parent_id.clone());
        let insert = request(
            &doc,
            vec![Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: artboard.clone(),
                    node_id: None,
                },
                position: Position::End,
                nodes: vec![parent, child, new_node("Footer", NodeKind::Frame)],
            })],
            &[(&artboard, 1)],
        );
        let committed = doc.apply(&insert, &actor, "").unwrap();
        let footer = NodeId(committed.result.created[2].id.clone());
        let read = doc
            .read(&ReadInput {
                project_id: doc.project.id.clone(),
                page_id: None,
                artboard_id: Some(artboard.clone()),
                node_id: None,
                depth: Some(0),
                format: ReadFormat::Outline,
                cursor: None,
            })
            .unwrap();
        assert_eq!(read.outline.len(), 2);
        assert!(read.truncated);
        assert_eq!(read.artboard_revision, Some(2));

        let move_up = request(
            &doc,
            vec![Op::MoveNodes(MoveNodes {
                node_ids: vec![footer.clone()],
                parent: Parent {
                    artboard_id: artboard.clone(),
                    node_id: None,
                },
                position: Position::Start,
            })],
            &[(&artboard, 2)],
        );
        doc.apply(&move_up, &actor, "").unwrap();
        assert_eq!(doc.children(&artboard, None)[0].id, footer);

        let into_self = request(
            &doc,
            vec![Op::MoveNodes(MoveNodes {
                node_ids: vec![parent_id.clone()],
                parent: Parent {
                    artboard_id: artboard.clone(),
                    node_id: Some(parent_id.clone()),
                },
                position: Position::End,
            })],
            &[(&artboard, 3)],
        );
        assert_eq!(
            doc.apply(&into_self, &actor, "").unwrap_err().code,
            ErrorCode::InvalidOp
        );

        let delete = request(
            &doc,
            vec![Op::DeleteNodes(DeleteNodes {
                node_ids: vec![parent_id],
            })],
            &[(&artboard, 3)],
        );
        let committed = doc.apply(&delete, &actor, "").unwrap();
        assert_eq!(committed.changes.nodes.len(), 2);
        assert_eq!(doc.node_count(), 1);
        let saved = serde_json::to_string(&doc.saved()).unwrap();
        let back = Doc::from_saved(serde_json::from_str(&saved).unwrap());
        assert_eq!(back.node_count(), 1);
        assert_eq!(back.project.id, doc.project.id);
    }
    #[test]
    fn locked_layers_keep_their_interactions() {
        let (mut doc, actor, artboard) = setup();
        let id = NodeId::generate();
        let mut button = new_node("Pay", NodeKind::Frame);
        button.id = Some(id.clone());
        let back: delight_protocol::Interaction = serde_json::from_str(
            r#"{"trigger":{"kind":"click"},"action":{"kind":"back","transition":{"animation":"dissolve"}}}"#,
        )
        .unwrap();
        button.interactions = vec![back.clone()];
        let insert = request(
            &doc,
            vec![Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: artboard.clone(),
                    node_id: None,
                },
                position: Position::End,
                nodes: vec![button],
            })],
            &[(&artboard, 1)],
        );
        doc.apply(&insert, &actor, "").unwrap();
        // Inserted interactions are stored with their defaults filled in.
        let stored = &doc.node_in(0, &id).unwrap().interactions;
        assert_eq!(stored, &vec![back.normalized()]);

        let patch = |doc: &Doc, locked: Option<bool>, interactions: Option<Vec<_>>| {
            let revision = doc.artboards[&artboard].revision;
            request(
                doc,
                vec![Op::PatchNode(PatchNode {
                    node_id: id.clone(),
                    name: None,
                    visible: None,
                    locked,
                    set: BTreeMap::new(),
                    unset: vec![],
                    interactions,
                })],
                &[(&artboard, revision)],
            )
        };
        let lock = patch(&doc, Some(true), None);
        doc.apply(&lock, &actor, "").unwrap();
        let clear = patch(&doc, None, Some(vec![]));
        assert_eq!(
            doc.apply(&clear, &actor, "").unwrap_err().code,
            ErrorCode::Locked
        );
        assert_eq!(doc.node_in(0, &id).unwrap().interactions.len(), 1);
    }
}
