//! The in-memory stand-in for the runtime.
//!
//! [`MemoryBackend`] implements [`Backend`] over plain data, seeded with the
//! Atom project, so the tools can be built and tested before the write
//! engine, store and sync hub land. It keeps revisions, generations,
//! operation receipts, attributed history, per-session undo and redo, and
//! checkpoints the way the contracts describe. It has no renderer and no
//! lint runner, so those checks report `unavailable`.

mod engine;
pub mod order;
pub mod seed;
pub mod state;
mod tsx;

use crate::backend::{
    AssetUpload, Availability, Backend, BackendResult, CheckpointRequest, RecoverRequest,
    UndoTargets,
};
use crate::util::{error, not_found, now_rfc3339, sha256_hex};
use delight_protocol::mcp::{ProjectSummary, SharedSelection};
use delight_protocol::{
    Actor, AddAsset, AgentSessionId, Artboard, ArtboardChange, ArtboardChangeKind, ArtboardId,
    Asset, AssetId, AssetKind, AssetLicense, ChangeSummary, CheckNotRun, CheckStatus, CheckSummary,
    Checkpoint, CheckpointId, Comparison, ComponentId, CreateArtboard, DesignLink, ErrorCode,
    Expectations, Generation, HistoryEntry, InsertNodes, Issue, Library, NewNode, Node, NodeId, Op,
    OperationId, Page, PageId, Parent, Policy, Position, Project, ProjectId, ProtocolError,
    RestorePlan, VariableId, VersionRef, WriteRequest, WriteResult,
};
use engine::current_revisions;
use state::{ProjectEntry, ProjectState, Receipt, UndoStep};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// The runtime stand-in: projects in memory, nothing on disk.
#[derive(Debug)]
pub struct MemoryBackend {
    projects: Mutex<BTreeMap<ProjectId, ProjectEntry>>,
}

impl Default for MemoryBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl MemoryBackend {
    /// A runtime with the Atom project open, Mira's selection shared.
    pub fn new() -> Self {
        let state = seed::atom();
        let mut entry = ProjectEntry::new(state);
        entry.selections = seed::selections();
        let mut projects = BTreeMap::new();
        projects.insert(entry.state.project.id.clone(), entry);
        Self {
            projects: Mutex::new(projects),
        }
    }

    /// A runtime with no projects.
    pub fn empty() -> Self {
        Self {
            projects: Mutex::new(BTreeMap::new()),
        }
    }

    /// Replaces what people have selected in a project (for tests and demos).
    pub fn set_selections(
        &self,
        project: &ProjectId,
        selections: Vec<SharedSelection>,
    ) -> BackendResult<()> {
        self.with_mut(project, |entry| {
            entry.selections = selections;
            Ok(())
        })
    }

    fn lock(&self) -> MutexGuard<'_, BTreeMap<ProjectId, ProjectEntry>> {
        self.projects.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn with<T>(
        &self,
        project: &ProjectId,
        read: impl FnOnce(&ProjectEntry) -> BackendResult<T>,
    ) -> BackendResult<T> {
        let projects = self.lock();
        let entry = open_entry(projects.get(project), project)?;
        read(entry)
    }

    fn with_mut<T>(
        &self,
        project: &ProjectId,
        change: impl FnOnce(&mut ProjectEntry) -> BackendResult<T>,
    ) -> BackendResult<T> {
        let mut projects = self.lock();
        let entry = projects
            .get_mut(project)
            .ok_or_else(|| not_found("project", project.as_str()))?;
        if !entry.state.open {
            return Err(not_open(project));
        }
        change(entry)
    }

    fn summary_of(&self, project: &ProjectId) -> BackendResult<ProjectSummary> {
        let projects = self.lock();
        projects
            .get(project)
            .map(|entry| entry.state.summary())
            .ok_or_else(|| not_found("project", project.as_str()))
    }
}

fn not_open(project: &ProjectId) -> ProtocolError {
    let mut error = error(
        ErrorCode::ProjectNotOpen,
        format!("Project `{project}` is closed."),
    );
    error.details.next_action = Some("Open it with `project` action `open` first.".into());
    error
}

fn open_entry<'a>(
    entry: Option<&'a ProjectEntry>,
    project: &ProjectId,
) -> BackendResult<&'a ProjectEntry> {
    let entry = entry.ok_or_else(|| not_found("project", project.as_str()))?;
    if entry.state.open {
        Ok(entry)
    } else {
        Err(not_open(project))
    }
}

fn file_stem(name: &str) -> String {
    let stem: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let stem = stem.trim_matches('-').to_owned();
    if stem.is_empty() {
        "untitled".into()
    } else {
        stem
    }
}

fn unique_file_name(projects: &BTreeMap<ProjectId, ProjectEntry>, name: &str) -> String {
    let stem = file_stem(name);
    let taken: BTreeSet<&str> = projects
        .values()
        .map(|entry| entry.state.file_name.as_str())
        .collect();
    let mut candidate = format!("{stem}.delight");
    let mut counter = 2;
    while taken.contains(candidate.as_str()) {
        candidate = format!("{stem}-{counter}.delight");
        counter += 1;
    }
    candidate
}

fn checks() -> CheckSummary {
    CheckSummary {
        structure: CheckStatus::Passed,
        shadcn: CheckStatus::Unavailable(CheckNotRun {
            reason: "lint_runner_missing".into(),
        }),
        visual: CheckStatus::Unavailable(CheckNotRun {
            reason: "render_unavailable".into(),
        }),
    }
}

/// A link to the first changed thing: its artboard and the changed nodes
/// on it.
fn link_for(state: &ProjectState, artboard: Option<&ArtboardId>, nodes: &[NodeId]) -> String {
    let artboard = artboard.and_then(|id| state.artboard(id));
    let node_ids: Vec<NodeId> = match artboard {
        Some(artboard) => nodes
            .iter()
            .filter(|id| {
                state
                    .nodes
                    .iter()
                    .any(|node| node.id == **id && node.artboard_id == artboard.id)
            })
            .take(20)
            .cloned()
            .collect(),
        None => Vec::new(),
    };
    DesignLink {
        project_id: state.project.id.clone(),
        page_id: artboard.map(|artboard| artboard.page_id.clone()),
        artboard_id: artboard.map(|artboard| artboard.id.clone()),
        node_ids,
        checkpoint_id: None,
    }
    .to_path()
}

fn internal(message: impl Into<String>) -> ProtocolError {
    error(ErrorCode::Internal, message)
}

/// Moves `entry` to `next`, recording history and an undo step.
struct Commit<'a> {
    operation_id: OperationId,
    actor: &'a Actor,
    label: Option<String>,
    summary: ChangeSummary,
    undoable: bool,
}

fn record(entry: &mut ProjectEntry, next: ProjectState, commit: Commit<'_>) -> u64 {
    let sequence = entry.history.last().map_or(1, |last| last.sequence + 1);
    let changed: BTreeMap<ArtboardId, u64> = next
        .artboards
        .iter()
        .filter(|artboard| {
            entry
                .state
                .artboard(&artboard.id)
                .is_none_or(|before| before.revision != artboard.revision)
        })
        .map(|artboard| (artboard.id.clone(), artboard.revision))
        .collect();
    entry.history.push(HistoryEntry {
        sequence,
        operation_id: commit.operation_id,
        actor: commit.actor.clone(),
        label: commit.label,
        at: now_rfc3339(),
        generation: next.project.generation,
        document_revision: next.project.document_revision,
        library_revision: next.project.library_revision,
        artboards: changed,
        summary: commit.summary,
        undoable: commit.undoable,
    });
    let before = std::mem::replace(&mut entry.state, next);
    if commit.undoable {
        let session = session_key(commit.actor);
        entry
            .undo
            .entry(session.clone())
            .or_default()
            .push(UndoStep {
                sequence,
                before,
                after: entry.state.clone(),
            });
        entry.redo.remove(&session);
    }
    sequence
}

fn session_key(actor: &Actor) -> String {
    actor.agent.as_ref().map_or_else(
        || actor.id.to_string(),
        |agent| agent.session_id.to_string(),
    )
}

fn result_for(
    state: &ProjectState,
    operation_id: OperationId,
    actor: &Actor,
    artboards: BTreeMap<ArtboardId, u64>,
    link: String,
) -> WriteResult {
    WriteResult {
        project_id: state.project.id.clone(),
        operation_id,
        actor_id: actor.id.clone(),
        generation: state.project.generation,
        document_revision: state.project.document_revision,
        library_revision: state.project.library_revision,
        artboards,
        created: Vec::new(),
        checks: checks(),
        replayed: false,
        link,
        dry_run: None,
    }
}

/// Looks up a stored receipt: the original result for an identical replay,
/// `operation_id_reused` for different content.
fn replay(
    entry: &ProjectEntry,
    operation_id: &OperationId,
    request: &serde_json::Value,
) -> BackendResult<Option<WriteResult>> {
    match entry.receipts.get(operation_id) {
        None => Ok(None),
        Some(receipt) if receipt.request == *request => {
            let mut result = receipt.result.clone();
            result.replayed = true;
            Ok(Some(result))
        }
        Some(_) => {
            let mut error = error(
                ErrorCode::OperationIdReused,
                format!("Operation ID `{operation_id}` was already used for a different change."),
            );
            error.details.next_action = Some("Use a new operation ID for a new change.".into());
            Err(error)
        }
    }
}

fn commit_write(
    entry: &mut ProjectEntry,
    request: &WriteRequest,
    actor: &Actor,
) -> BackendResult<WriteResult> {
    let fingerprint = serde_json::to_value(request).map_err(|err| internal(err.to_string()))?;
    if let Some(result) = replay(entry, &request.operation_id, &fingerprint)? {
        return Ok(result);
    }
    let applied = engine::apply(&entry.state, request, actor)?;
    let link = link_for(
        &applied.state,
        applied.focus_artboard.as_ref(),
        &applied.changed_nodes,
    );
    if request.dry_run {
        let mut result = result_for(
            &entry.state,
            request.operation_id.clone(),
            actor,
            applied.artboards,
            link,
        );
        result.created = applied.created;
        result.dry_run = Some(applied.report);
        return Ok(result);
    }
    let mut result = result_for(
        &applied.state,
        request.operation_id.clone(),
        actor,
        applied.artboards,
        link,
    );
    result.created = applied.created;
    record(
        entry,
        applied.state,
        Commit {
            operation_id: request.operation_id.clone(),
            actor,
            label: request.label.clone(),
            summary: applied.summary,
            undoable: true,
        },
    );
    entry.receipts.insert(
        request.operation_id.clone(),
        Receipt {
            request: fingerprint,
            result: result.clone(),
        },
    );
    Ok(result)
}

/// The state `to` with revisions moved on from `from`, so a return to an
/// earlier state still advances every revision it touches.
fn advance(from: &ProjectState, to: &ProjectState) -> ProjectState {
    let mut next = to.clone();
    next.file_name.clone_from(&from.file_name);
    next.open = from.open;
    next.project.generation = from.project.generation;
    next.project.document_revision = from.project.document_revision
        + u64::from(from.project.document_revision != to.project.document_revision);
    next.project.library_revision = from.project.library_revision
        + u64::from(from.project.library_revision != to.project.library_revision);
    next.library.revision = next.project.library_revision;
    next.project.updated_at = now_rfc3339();
    for artboard in &mut next.artboards {
        artboard.revision = match from.artboard(&artboard.id) {
            Some(current) if current.revision == artboard.revision => current.revision,
            Some(current) => current.revision + 1,
            None => artboard.revision + 1,
        };
    }
    next
}

fn moved_artboards(from: &ProjectState, to: &ProjectState) -> BTreeMap<ArtboardId, u64> {
    to.artboards
        .iter()
        .filter(|artboard| {
            from.artboard(&artboard.id)
                .is_none_or(|before| before.revision != artboard.revision)
        })
        .map(|artboard| (artboard.id.clone(), artboard.revision))
        .collect()
}

fn conflict(message: &str) -> ProtocolError {
    let mut error = error(ErrorCode::Conflict, message);
    error.details.next_action =
        Some("Someone changed it since; read it again and make the change as a new write.".into());
    error
}

fn resolve_version<'a>(
    entry: &'a ProjectEntry,
    version: &VersionRef,
) -> BackendResult<&'a ProjectState> {
    match version {
        VersionRef::Current => Ok(&entry.state),
        VersionRef::Checkpoint(version) => entry
            .checkpoints
            .iter()
            .find(|(checkpoint, _)| checkpoint.id == version.checkpoint_id)
            .map(|(_, state)| state)
            .ok_or_else(|| not_found("checkpoint", version.checkpoint_id.as_str())),
    }
}

fn artboard_nodes<'a>(state: &'a ProjectState, artboard: &ArtboardId) -> Vec<&'a Node> {
    let mut nodes: Vec<&Node> = state
        .nodes
        .iter()
        .filter(|node| node.artboard_id == *artboard)
        .collect();
    nodes.sort_by(|a, b| a.id.cmp(&b.id));
    nodes
}

fn compare_states(from: &ProjectState, to: &ProjectState) -> Vec<ArtboardChange> {
    let mut changes = Vec::new();
    for artboard in &to.artboards {
        let change = match from.artboard(&artboard.id) {
            None => Some(ArtboardChangeKind::Added),
            Some(before)
                if before.page_id != artboard.page_id || before.order != artboard.order =>
            {
                Some(ArtboardChangeKind::Moved)
            }
            Some(before) => {
                let same_frame = Artboard {
                    revision: artboard.revision,
                    last_edited_by: artboard.last_edited_by.clone(),
                    ..before.clone()
                } == *artboard;
                let same_nodes =
                    artboard_nodes(from, &before.id) == artboard_nodes(to, &artboard.id);
                (!(same_frame && same_nodes)).then_some(ArtboardChangeKind::Changed)
            }
        };
        if let Some(change) = change {
            changes.push(ArtboardChange {
                artboard_id: artboard.id.clone(),
                name: artboard.name.clone(),
                page_id: artboard.page_id.clone(),
                change,
            });
        }
    }
    for artboard in &from.artboards {
        if to.artboard(&artboard.id).is_none() {
            changes.push(ArtboardChange {
                artboard_id: artboard.id.clone(),
                name: artboard.name.clone(),
                page_id: artboard.page_id.clone(),
                change: ArtboardChangeKind::Removed,
            });
        }
    }
    changes
}

fn changed_ids<T, I: Ord + Clone>(
    from: &[T],
    to: &[T],
    id: impl Fn(&T) -> &I,
    same: impl Fn(&T, &T) -> bool,
) -> Vec<I> {
    let mut ids = BTreeSet::new();
    for item in to {
        match from.iter().find(|before| id(before) == id(item)) {
            Some(before) if same(before, item) => {}
            _ => {
                ids.insert(id(item).clone());
            }
        }
    }
    for item in from {
        if !to.iter().any(|after| id(after) == id(item)) {
            ids.insert(id(item).clone());
        }
    }
    ids.into_iter().collect()
}

/// Nodes of one artboard in parent-first order, siblings by order.
fn tree_order(state: &ProjectState, artboard: &ArtboardId) -> Vec<Node> {
    let nodes: Vec<&Node> = state
        .nodes
        .iter()
        .filter(|node| node.artboard_id == *artboard)
        .collect();
    let mut out = Vec::new();
    let mut stack: Vec<&Node> = Vec::new();
    let mut roots: Vec<&Node> = nodes
        .iter()
        .copied()
        .filter(|node| node.parent_id.is_none())
        .collect();
    roots.sort_by(|a, b| b.order.cmp(&a.order));
    stack.extend(roots);
    while let Some(node) = stack.pop() {
        out.push(node.clone());
        let mut children: Vec<&Node> = nodes
            .iter()
            .copied()
            .filter(|child| child.parent_id.as_ref() == Some(&node.id))
            .collect();
        children.sort_by(|a, b| b.order.cmp(&a.order));
        stack.extend(children);
    }
    out
}

impl Backend for MemoryBackend {
    fn list_projects(&self) -> BackendResult<Vec<ProjectSummary>> {
        Ok(self
            .lock()
            .values()
            .map(|entry| entry.state.summary())
            .collect())
    }

    fn open_project(&self, file_name: &str) -> BackendResult<ProjectSummary> {
        let mut projects = self.lock();
        let entry = projects
            .values_mut()
            .find(|entry| entry.state.file_name == file_name)
            .ok_or_else(|| {
                let mut error = not_found("project file", file_name);
                error.details.next_action =
                    Some("List projects with `project` action `list`.".into());
                error
            })?;
        entry.state.open = true;
        Ok(entry.state.summary())
    }

    fn create_project(
        &self,
        name: &str,
        starter: bool,
        _actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        let mut projects = self.lock();
        let atom = seed::atom();
        let now = now_rfc3339();
        let id = ProjectId::generate();
        let library = if starter {
            atom.library.clone()
        } else {
            Library {
                revision: 0,
                collections: Vec::new(),
                variables: Vec::new(),
                components: Vec::new(),
                assets: Vec::new(),
            }
        };
        let state = ProjectState {
            project: Project {
                id: id.clone(),
                name: name.to_owned(),
                format_version: atom.project.format_version,
                generation: 0,
                document_revision: 0,
                library_revision: library.revision,
                created_at: now.clone(),
                updated_at: now,
            },
            file_name: unique_file_name(&projects, name),
            open: true,
            pages: vec![Page {
                id: PageId::generate(),
                name: "Page 1".into(),
                order: "i".into(),
            }],
            artboards: Vec::new(),
            nodes: Vec::new(),
            library,
            policy: atom.policy.clone(),
            exceptions: Vec::new(),
            issues: Vec::new(),
        };
        let summary = state.summary();
        projects.insert(id, ProjectEntry::new(state));
        Ok(summary)
    }

    fn rename_project(
        &self,
        project: &ProjectId,
        name: &str,
        _actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        self.with_mut(project, |entry| {
            entry.state.project.name = name.to_owned();
            entry.state.project.document_revision += 1;
            entry.state.project.updated_at = now_rfc3339();
            Ok(entry.state.summary())
        })
    }

    fn duplicate_project(
        &self,
        project: &ProjectId,
        name: Option<&str>,
        _actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        let mut projects = self.lock();
        let source = open_entry(projects.get(project), project)?;
        let mut state = source.state.clone();
        let name = name.map_or_else(|| format!("{} copy", state.project.name), str::to_owned);
        state.project.id = ProjectId::generate();
        state.project.name.clone_from(&name);
        state.project.created_at = now_rfc3339();
        state
            .project
            .updated_at
            .clone_from(&state.project.created_at);
        state.file_name = unique_file_name(&projects, &name);
        for issue in &mut state.issues {
            issue.project_id = state.project.id.clone();
        }
        let summary = state.summary();
        projects.insert(state.project.id.clone(), ProjectEntry::new(state));
        Ok(summary)
    }

    fn export_project_copy(
        &self,
        project: &ProjectId,
        name: Option<&str>,
    ) -> BackendResult<ProjectSummary> {
        let projects = self.lock();
        let source = open_entry(projects.get(project), project)?;
        let mut summary = source.state.summary();
        let name = name.map_or_else(|| format!("{} export", summary.project.name), str::to_owned);
        summary.file_name = unique_file_name(&projects, &name);
        summary.link = format!("/files/{}", summary.file_name);
        Ok(summary)
    }

    fn close_project(&self, project: &ProjectId) -> BackendResult<ProjectSummary> {
        {
            let mut projects = self.lock();
            let entry = projects
                .get_mut(project)
                .ok_or_else(|| not_found("project", project.as_str()))?;
            entry.state.open = false;
        }
        self.summary_of(project)
    }

    fn project(&self, project: &ProjectId) -> BackendResult<Project> {
        self.with(project, |entry| Ok(entry.state.project.clone()))
    }

    fn pages(&self, project: &ProjectId) -> BackendResult<Vec<Page>> {
        self.with(project, |entry| {
            let mut pages = entry.state.pages.clone();
            pages.sort_by(|a, b| a.order.cmp(&b.order));
            Ok(pages)
        })
    }

    fn artboards(
        &self,
        project: &ProjectId,
        page: Option<&PageId>,
    ) -> BackendResult<Vec<Artboard>> {
        self.with(project, |entry| {
            let missing_page = page.filter(|page| {
                !entry
                    .state
                    .pages
                    .iter()
                    .any(|candidate| candidate.id == **page)
            });
            if let Some(page) = missing_page {
                return Err(not_found("page", page.as_str()));
            }
            let page_order: BTreeMap<&PageId, &str> = entry
                .state
                .pages
                .iter()
                .map(|page| (&page.id, page.order.as_str()))
                .collect();
            let mut artboards: Vec<Artboard> = entry
                .state
                .artboards
                .iter()
                .filter(|artboard| page.is_none_or(|page| artboard.page_id == *page))
                .cloned()
                .collect();
            artboards.sort_by(|a, b| {
                (page_order.get(&a.page_id), &a.order).cmp(&(page_order.get(&b.page_id), &b.order))
            });
            Ok(artboards)
        })
    }

    fn nodes(&self, project: &ProjectId, artboard: &ArtboardId) -> BackendResult<Vec<Node>> {
        self.with(project, |entry| {
            if entry.state.artboard(artboard).is_none() {
                return Err(not_found("artboard", artboard.as_str()));
            }
            Ok(entry
                .state
                .nodes
                .iter()
                .filter(|node| node.artboard_id == *artboard)
                .cloned()
                .collect())
        })
    }

    fn library(&self, project: &ProjectId) -> BackendResult<Library> {
        self.with(project, |entry| Ok(entry.state.library.clone()))
    }

    fn policy(&self, project: &ProjectId) -> BackendResult<Policy> {
        self.with(project, |entry| Ok(entry.state.policy.clone()))
    }

    fn issues(&self, project: &ProjectId) -> BackendResult<Vec<Issue>> {
        self.with(project, |entry| Ok(entry.state.issues.clone()))
    }

    fn selections(&self, project: &ProjectId) -> BackendResult<Vec<SharedSelection>> {
        self.with(project, |entry| Ok(entry.selections.clone()))
    }

    fn history(&self, project: &ProjectId) -> BackendResult<Vec<HistoryEntry>> {
        self.with(project, |entry| Ok(entry.history.clone()))
    }

    fn checkpoints(&self, project: &ProjectId) -> BackendResult<Vec<Checkpoint>> {
        self.with(project, |entry| {
            Ok(entry
                .checkpoints
                .iter()
                .map(|(checkpoint, _)| checkpoint.clone())
                .collect())
        })
    }

    fn agents(&self, project: &ProjectId) -> BackendResult<Vec<Actor>> {
        self.with(project, |entry| Ok(entry.agents.clone()))
    }

    fn register_agent(&self, project: &ProjectId, actor: &Actor) -> BackendResult<()> {
        self.with_mut(project, |entry| {
            match entry.agents.iter_mut().find(|known| known.id == actor.id) {
                Some(known) => *known = actor.clone(),
                None => entry.agents.push(actor.clone()),
            }
            Ok(())
        })
    }

    fn write(&self, request: &WriteRequest, actor: &Actor) -> BackendResult<WriteResult> {
        self.with_mut(&request.project_id, |entry| {
            commit_write(entry, request, actor)
        })
    }

    fn upload_asset(
        &self,
        upload: &AssetUpload<'_>,
        actor: &Actor,
    ) -> BackendResult<(Asset, WriteResult)> {
        self.with_mut(upload.project_id, |entry| {
            let sha256 = sha256_hex(upload.bytes);
            if let Some(existing) = entry
                .state
                .library
                .assets
                .iter()
                .find(|asset| asset.sha256 == sha256)
                .cloned()
            {
                if let Some(receipt) = entry.receipts.get(upload.operation_id) {
                    let mut result = receipt.result.clone();
                    result.replayed = true;
                    return Ok((existing, result));
                }
                let result = result_for(
                    &entry.state,
                    upload.operation_id.clone(),
                    actor,
                    BTreeMap::new(),
                    format!("/p/{}", entry.state.project.id),
                );
                return Ok((existing, result));
            }
            let kind = if upload.mime.starts_with("font/") {
                AssetKind::Font
            } else {
                AssetKind::Image
            };
            let asset = Asset {
                id: AssetId::generate(),
                name: upload.name.to_owned(),
                kind,
                mime: upload.mime.to_owned(),
                sha256,
                bytes: upload.bytes.len() as u64,
                width: None,
                height: None,
                license: AssetLicense::Unknown,
                fallback_family: None,
            };
            let request = WriteRequest {
                project_id: upload.project_id.clone(),
                operation_id: upload.operation_id.clone(),
                expect: upload.expect.clone(),
                ops: vec![Op::AddAsset(AddAsset {
                    asset: asset.clone(),
                })],
                dry_run: false,
                label: Some(format!("Uploading {}", upload.name)),
            };
            let result = commit_write(entry, &request, actor)?;
            entry
                .asset_bytes
                .insert(asset.id.clone(), upload.bytes.to_vec());
            Ok((asset, result))
        })
    }

    fn undo(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
        operation_id: &OperationId,
        actor: &Actor,
    ) -> BackendResult<WriteResult> {
        self.with_mut(project, |entry| {
            let fingerprint = serde_json::json!({ "undo": session });
            if let Some(result) = replay(entry, operation_id, &fingerprint)? {
                return Ok(result);
            }
            let key = session.to_string();
            let step = entry
                .undo
                .get(&key)
                .and_then(|steps| steps.last())
                .cloned()
                .ok_or_else(|| {
                    let mut error = error(ErrorCode::NotFound, "Nothing of yours to undo.");
                    error.details.next_action = Some("Check `history` for your writes.".into());
                    error
                })?;
            if entry.state != step.after {
                return Err(conflict(
                    "Your last write was changed by a later write, so it cannot be undone alone.",
                ));
            }
            let next = advance(&entry.state, &step.before);
            let artboards = moved_artboards(&entry.state, &next);
            let label = entry
                .history
                .iter()
                .find(|history| history.sequence == step.sequence)
                .and_then(|history| history.label.clone())
                .map_or_else(|| "Undo".to_owned(), |label| format!("Undo: {label}"));
            let link = link_for(&next, artboards.keys().next(), &[]);
            let result = result_for(&next, operation_id.clone(), actor, artboards.clone(), link);
            let summary = ChangeSummary {
                updated: artboards.len() as u32,
                artboard_ids: artboards.keys().cloned().collect(),
                ..ChangeSummary::default()
            };
            if let Some(steps) = entry.undo.get_mut(&key) {
                steps.pop();
            }
            let redo = UndoStep {
                sequence: step.sequence,
                before: next.clone(),
                after: step.after,
            };
            record(
                entry,
                next,
                Commit {
                    operation_id: operation_id.clone(),
                    actor,
                    label: Some(label),
                    summary,
                    undoable: false,
                },
            );
            entry.redo.entry(key).or_default().push(redo);
            entry.receipts.insert(
                operation_id.clone(),
                Receipt {
                    request: fingerprint,
                    result: result.clone(),
                },
            );
            Ok(result)
        })
    }

    fn redo(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
        operation_id: &OperationId,
        actor: &Actor,
    ) -> BackendResult<WriteResult> {
        self.with_mut(project, |entry| {
            let fingerprint = serde_json::json!({ "redo": session });
            if let Some(result) = replay(entry, operation_id, &fingerprint)? {
                return Ok(result);
            }
            let key = session.to_string();
            let step = entry
                .redo
                .get(&key)
                .and_then(|steps| steps.last())
                .cloned()
                .ok_or_else(|| error(ErrorCode::NotFound, "Nothing of yours to redo."))?;
            if entry.state != step.before {
                return Err(conflict(
                    "The project changed after your undo, so it cannot be redone.",
                ));
            }
            let next = advance(&entry.state, &step.after);
            let artboards = moved_artboards(&entry.state, &next);
            let link = link_for(&next, artboards.keys().next(), &[]);
            let result = result_for(&next, operation_id.clone(), actor, artboards.clone(), link);
            let summary = ChangeSummary {
                updated: artboards.len() as u32,
                artboard_ids: artboards.keys().cloned().collect(),
                ..ChangeSummary::default()
            };
            if let Some(steps) = entry.redo.get_mut(&key) {
                steps.pop();
            }
            let redo_stack = entry.redo.remove(&key);
            record(
                entry,
                next,
                Commit {
                    operation_id: operation_id.clone(),
                    actor,
                    label: Some("Redo".into()),
                    summary,
                    undoable: true,
                },
            );
            // `record` clears the redo stack for a new write; a redo keeps
            // the rest of it.
            if let Some(stack) = redo_stack {
                entry.redo.insert(key, stack);
            }
            entry.receipts.insert(
                operation_id.clone(),
                Receipt {
                    request: fingerprint,
                    result: result.clone(),
                },
            );
            Ok(result)
        })
    }

    fn undo_targets(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
    ) -> BackendResult<UndoTargets> {
        self.with(project, |entry| {
            let key = session.to_string();
            let find = |steps: Option<&Vec<UndoStep>>| {
                steps.and_then(|steps| steps.last()).and_then(|step| {
                    entry
                        .history
                        .iter()
                        .find(|history| history.sequence == step.sequence)
                        .cloned()
                })
            };
            Ok(UndoTargets {
                next_undo: find(entry.undo.get(&key)),
                next_redo: find(entry.redo.get(&key)),
            })
        })
    }

    fn create_checkpoint(
        &self,
        request: &CheckpointRequest<'_>,
        actor: &Actor,
    ) -> BackendResult<Checkpoint> {
        self.with_mut(request.project_id, |entry| {
            let earlier = request
                .operation_id
                .and_then(|operation_id| entry.checkpoint_ops.get(operation_id));
            if let Some(id) = earlier {
                return entry
                    .checkpoints
                    .iter()
                    .find(|(checkpoint, _)| checkpoint.id == *id)
                    .map(|(checkpoint, _)| checkpoint.clone())
                    .ok_or_else(|| not_found("checkpoint", id.as_str()));
            }
            let state = &entry.state;
            let changed_artboards = match entry.checkpoints.last() {
                Some((_, previous)) => compare_states(previous, state)
                    .into_iter()
                    .filter(|change| change.change != ArtboardChangeKind::Removed)
                    .map(|change| change.artboard_id)
                    .collect(),
                None => state.artboards.iter().map(|ab| ab.id.clone()).collect(),
            };
            let checkpoint = Checkpoint {
                id: CheckpointId::generate(),
                name: request.name.to_owned(),
                note: request.note.to_owned(),
                author: actor.clone(),
                created_at: now_rfc3339(),
                generation: state.project.generation,
                document_revision: state.project.document_revision,
                library_revision: state.project.library_revision,
                changed_artboards,
                automatic: false,
                bytes: state.approximate_bytes(),
            };
            let snapshot = entry.state.clone();
            entry.checkpoints.push((checkpoint.clone(), snapshot));
            if let Some(operation_id) = request.operation_id {
                entry
                    .checkpoint_ops
                    .insert(operation_id.clone(), checkpoint.id.clone());
            }
            Ok(checkpoint)
        })
    }

    fn compare(
        &self,
        project: &ProjectId,
        from: &VersionRef,
        to: &VersionRef,
    ) -> BackendResult<Comparison> {
        self.with(project, |entry| {
            let before = resolve_version(entry, from)?;
            let after = resolve_version(entry, to)?;
            let components: Vec<ComponentId> = changed_ids(
                &before.library.components,
                &after.library.components,
                |component| &component.id,
                |a, b| a == b,
            );
            let variables: Vec<VariableId> = changed_ids(
                &before.library.variables,
                &after.library.variables,
                |variable| &variable.id,
                |a, b| a.values == b.values && a.name == b.name && a.css_name == b.css_name,
            );
            Ok(Comparison {
                from: from.clone(),
                to: to.clone(),
                artboards: compare_states(before, after),
                components,
                variables,
            })
        })
    }

    fn plan_restore(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
    ) -> BackendResult<RestorePlan> {
        self.with(project, |entry| {
            let target = resolve_version(
                entry,
                &VersionRef::Checkpoint(delight_protocol::CheckpointVersion {
                    checkpoint_id: checkpoint.clone(),
                }),
            )?;
            let mut active_editors: Vec<Actor> = Vec::new();
            for actor in entry
                .selections
                .iter()
                .map(|selection| &selection.actor)
                .chain(&entry.agents)
            {
                if !active_editors
                    .iter()
                    .any(|known| known.display_name == actor.display_name)
                {
                    active_editors.push(actor.clone());
                }
            }
            Ok(RestorePlan {
                checkpoint_id: checkpoint.clone(),
                active_editors,
                affected_artboards: compare_states(&entry.state, target)
                    .into_iter()
                    .map(|change| change.artboard_id)
                    .collect(),
                expected_generation: entry.state.project.generation,
            })
        })
    }

    fn restore(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
        expected_generation: Generation,
        actor: &Actor,
    ) -> BackendResult<WriteResult> {
        self.with_mut(project, |entry| {
            if expected_generation != entry.state.project.generation {
                let mut error = error(
                    ErrorCode::StaleGeneration,
                    format!(
                        "The generation is {}, not {expected_generation}.",
                        entry.state.project.generation
                    ),
                );
                error.details.current = Some(current_revisions(&entry.state));
                error.details.next_action =
                    Some("Plan the restore again and confirm the new plan.".into());
                return Err(error);
            }
            let target = resolve_version(
                entry,
                &VersionRef::Checkpoint(delight_protocol::CheckpointVersion {
                    checkpoint_id: checkpoint.clone(),
                }),
            )?
            .clone();
            let mut next = advance(&entry.state, &target);
            next.project.generation = entry.state.project.generation + 1;
            next.project.document_revision = entry.state.project.document_revision + 1;
            next.project.library_revision = entry.state.project.library_revision + 1;
            next.library.revision = next.project.library_revision;
            let artboards = moved_artboards(&entry.state, &next);
            let operation_id = OperationId::generate();
            let result = result_for(
                &next,
                operation_id.clone(),
                actor,
                artboards.clone(),
                format!("/p/{}", next.project.id),
            );
            let summary = ChangeSummary {
                updated: artboards.len() as u32,
                artboard_ids: artboards.into_keys().collect(),
                ..ChangeSummary::default()
            };
            let name = entry
                .checkpoints
                .iter()
                .find(|(candidate, _)| candidate.id == *checkpoint)
                .map(|(candidate, _)| candidate.name.clone())
                .unwrap_or_default();
            record(
                entry,
                next,
                Commit {
                    operation_id,
                    actor,
                    label: Some(format!("Restoring {name}")),
                    summary,
                    undoable: false,
                },
            );
            entry.undo.clear();
            entry.redo.clear();
            Ok(result)
        })
    }

    fn recover(&self, request: &RecoverRequest<'_>, actor: &Actor) -> BackendResult<WriteResult> {
        self.with_mut(request.project_id, |entry| {
            let source = resolve_version(
                entry,
                &VersionRef::Checkpoint(delight_protocol::CheckpointVersion {
                    checkpoint_id: request.checkpoint_id.clone(),
                }),
            )?;
            let artboard = source
                .artboard(request.artboard_id)
                .cloned()
                .ok_or_else(|| {
                    not_found("artboard in that checkpoint", request.artboard_id.as_str())
                })?;
            let nodes = tree_order(source, &artboard.id);
            let new_artboard = ArtboardId::generate();
            let ids: BTreeMap<NodeId, NodeId> = nodes
                .iter()
                .map(|node| (node.id.clone(), NodeId::generate()))
                .collect();
            let new_nodes: Vec<NewNode> = nodes
                .iter()
                .map(|node| NewNode {
                    id: ids.get(&node.id).cloned(),
                    parent_id: node
                        .parent_id
                        .as_ref()
                        .and_then(|parent| ids.get(parent))
                        .cloned(),
                    kind: node.kind,
                    name: node.name.clone(),
                    props: node.props.clone(),
                    instance: node.instance.clone(),
                    slot: node.slot.clone(),
                    interactions: {
                        let mut interactions = node.interactions.clone();
                        delight_protocol::remap_interactions(&mut interactions, &ids);
                        interactions
                    },
                })
                .collect();
            let mut ops = vec![Op::CreateArtboard(CreateArtboard {
                id: Some(new_artboard.clone()),
                page_id: request.page_id.clone(),
                name: format!("{} (recovered)", artboard.name),
                x: artboard.x,
                y: artboard.y,
                width: artboard.width,
                height: artboard.height,
                modes: artboard.modes.clone(),
            })];
            if !new_nodes.is_empty() {
                ops.push(Op::InsertNodes(InsertNodes {
                    parent: Parent {
                        artboard_id: new_artboard,
                        node_id: None,
                    },
                    position: Position::End,
                    nodes: new_nodes,
                }));
            }
            let write = WriteRequest {
                project_id: request.project_id.clone(),
                operation_id: request.operation_id.clone(),
                expect: Expectations {
                    artboards: BTreeMap::new(),
                    ..request.expect.clone()
                },
                ops,
                dry_run: false,
                label: Some(format!("Recovering {}", artboard.name)),
            };
            commit_write(entry, &write, actor)
        })
    }

    fn delete_checkpoint(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
        _actor: &Actor,
    ) -> BackendResult<u64> {
        self.with_mut(project, |entry| {
            let position = entry
                .checkpoints
                .iter()
                .position(|(candidate, _)| candidate.id == *checkpoint)
                .ok_or_else(|| not_found("checkpoint", checkpoint.as_str()))?;
            let (removed, _) = entry.checkpoints.remove(position);
            entry.checkpoint_ops.retain(|_, id| id != checkpoint);
            Ok(removed.bytes)
        })
    }

    fn lint(
        &self,
        project: &ProjectId,
        scope: &crate::backend::LintScope,
    ) -> BackendResult<Availability<crate::backend::LintRun>> {
        // The stand-in has no lint runner; it still checks the scope exists.
        self.with(project, |entry| {
            let missing = scope
                .artboard_id
                .as_ref()
                .filter(|artboard| entry.state.artboard(artboard).is_none());
            if let Some(artboard) = missing {
                return Err(not_found("artboard", artboard.as_str()));
            }
            Ok(Availability::unavailable(
                "lint_runner_missing: no lint runner is attached to this runtime",
            ))
        })
    }

    fn print_tsx(
        &self,
        project: &ProjectId,
        _artboard: &Artboard,
        nodes: &[Node],
        roots: &[NodeId],
    ) -> BackendResult<Availability<String>> {
        self.with(project, |entry| {
            Ok(Availability::Available(tsx::print(
                nodes,
                roots,
                &entry.state.library,
            )))
        })
    }
}
