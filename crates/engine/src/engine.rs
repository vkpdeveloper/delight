//! Planning a write: request checks, revision checks, applying the ops to a
//! staged copy, and turning the result into one commit.

use crate::checks::{CheckFamily, Checker, NoCheckers, required_families};
use crate::errors::{Result, at, in_op};
use crate::fingerprint::request_fingerprint;
use crate::read::{Commit, DocumentRead, Receipt};
use crate::staged::{Key, Staged};
use crate::time::now_rfc3339;
use crate::tsx::{NoTsx, Tsx};
use crate::validate::check_override;
use delight_protocol::sync::{
    ArtboardChanged, AssetChanged, Change, CollectionChanged, ComponentChanged, CursorNode,
    CursorTarget, ExceptionChanged, NodeChanged, PageChanged, PolicyChanged, ProjectChanged,
    Removed, VariableChanged,
};
use delight_protocol::{
    Actor, Artboard, ArtboardId, CheckNotRun, CheckStatus, CheckSummary, ComponentId,
    CurrentRevisions, DesignLink, DryRunReport, Enforcement, ErrorCode, Generation, LikelyConflict,
    MAX_LABEL_LEN, MAX_OPS_PER_BATCH, MAX_TSX_BYTES, NodeId, Op, OpScope, Revision, VariableId,
    WriteRequest, WriteResult,
};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// What the caller may do in this project.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Role {
    /// Can read and subscribe, but not write.
    Viewer,
    /// Can edit the document and the library.
    Editor,
    /// Can also change the project's policy.
    Maintainer,
}

/// Who is writing, and when.
#[derive(Clone, Debug, PartialEq)]
pub struct WriteContext {
    pub actor: Actor,
    pub role: Role,
    /// RFC 3339 time stamped on the project and on recorded exceptions.
    pub now: String,
}

impl WriteContext {
    /// A context stamped with the current time.
    pub fn new(actor: Actor, role: Role) -> Self {
        Self {
            actor,
            role,
            now: now_rfc3339(),
        }
    }
}

/// Something the caller should hear about a successful write that is not
/// part of the result.
#[derive(Clone, Debug, PartialEq)]
pub enum Notice {
    /// A variable's CSS name changed, so code that uses the old name needs
    /// updating.
    CssNameChanged {
        variable_id: VariableId,
        from: String,
        to: String,
    },
}

/// The revisions a plan was made against, so the writer can tell whether
/// another write landed before it took the commit lock.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Seen {
    pub generation: Generation,
    pub document: Revision,
    pub library: Revision,
    /// Every artboard the plan changed or expected, with its revision then
    /// (`None` when it did not exist yet).
    pub artboards: BTreeMap<ArtboardId, Option<Revision>>,
}

impl Seen {
    /// Whether the view still shows the revisions this plan read.
    pub fn still_current(&self, view: &dyn DocumentRead) -> bool {
        let project = view.project();
        project.generation == self.generation
            && project.document_revision == self.document
            && project.library_revision == self.library
            && self
                .artboards
                .iter()
                .all(|(id, revision)| view.artboard(id).map(|a| a.revision) == *revision)
    }
}

/// A validated write, ready to commit.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub commit: Commit,
    pub result: WriteResult,
    pub notices: Vec<Notice>,
    pub(crate) seen: Seen,
}

/// What planning a request produced.
#[derive(Clone, Debug, PartialEq)]
pub enum Planned {
    /// The operation ID already committed with identical content; this is
    /// its stored result with `replayed: true`. Nothing to commit.
    Replayed(WriteResult),
    /// A dry run: the result with its report. Nothing to commit.
    DryRun(WriteResult),
    /// A write to commit.
    Ready(Box<Plan>),
}

/// Plans writes. Cheap to clone; holds the TSX compiler and checkers.
#[derive(Clone)]
pub struct Engine {
    tsx: Arc<dyn Tsx>,
    checker: Arc<dyn Checker>,
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Debug for Engine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Engine").finish_non_exhaustive()
    }
}

impl Engine {
    /// An engine without a TSX compiler or lint and render checks.
    pub fn new() -> Self {
        Self {
            tsx: Arc::new(NoTsx),
            checker: Arc::new(NoCheckers),
        }
    }

    pub fn with_tsx(mut self, tsx: impl Tsx + 'static) -> Self {
        self.tsx = Arc::new(tsx);
        self
    }

    pub fn with_checker(mut self, checker: impl Checker + 'static) -> Self {
        self.checker = Arc::new(checker);
        self
    }

    pub fn tsx(&self) -> &dyn Tsx {
        &*self.tsx
    }

    /// Validates a request against a view of the project and works out
    /// everything the write changes. Never mutates the view.
    pub fn plan(
        &self,
        view: &dyn DocumentRead,
        ctx: &WriteContext,
        request: &WriteRequest,
    ) -> Result<Planned> {
        check_request(view, ctx, request)?;
        let fingerprint = request_fingerprint(request);
        if !request.dry_run
            && let Some(receipt) = view.receipt(&request.operation_id)
        {
            // A retry is answered from its receipt before any revision
            // check: the revisions have moved on because of this very write.
            if receipt.fingerprint == fingerprint {
                let mut result = receipt.result;
                result.replayed = true;
                return Ok(Planned::Replayed(result));
            }
            return Err(at(
                ErrorCode::OperationIdReused,
                "operationId",
                format!(
                    "The operation ID {} was already used for a different batch.",
                    request.operation_id
                ),
            )
            .with_next_action("Send this batch with a new operation ID."));
        }
        self.check_revisions(view, request)?;

        let mut staged = Staged::new(view, ctx, &request.expect, &*self.tsx);
        for (index, op) in request.ops.iter().enumerate() {
            apply(&mut staged, op).map_err(|error| in_op(error, index))?;
        }

        let built = build(&staged);
        let checks = self.checks(&staged, request, &built.changes, built.is_empty())?;

        if request.dry_run {
            let mut result = built.result_with(checks, &staged, request);
            result.dry_run = Some(dry_run_report(&staged, &built));
            return Ok(Planned::DryRun(result));
        }

        let result = built.result_with(checks, &staged, request);
        let seen = Seen {
            generation: built.base_project.generation,
            document: built.base_project.document_revision,
            library: built.base_project.library_revision,
            artboards: request
                .expect
                .artboards
                .keys()
                .chain(built.artboards_out.keys())
                .map(|id| (id.clone(), view.artboard(id).map(|a| a.revision)))
                .collect(),
        };
        let commit = Commit {
            operation_id: request.operation_id.clone(),
            actor_id: ctx.actor.id.clone(),
            label: request.label.clone(),
            project: built.project,
            changes: built.changes,
            receipt: Receipt {
                fingerprint,
                result: result.clone(),
            },
            cursor: built.cursor,
            reshaped_artboards: built.reshaped,
        };
        Ok(Planned::Ready(Box::new(Plan {
            commit,
            result,
            notices: staged.notices,
            seen,
        })))
    }

    fn check_revisions(&self, view: &dyn DocumentRead, request: &WriteRequest) -> Result<()> {
        let project = view.project();
        let expect = &request.expect;
        let current = || current_revisions(view, request);
        if expect.generation != project.generation {
            return Err(at(
                ErrorCode::StaleGeneration,
                "expect.generation",
                format!(
                    "The project was restored from a checkpoint and is at generation {}, but the \
                     batch expected {}.",
                    project.generation, expect.generation
                ),
            )
            .with_next_action("Read the project again and rebuild the batch against it.")
            .with_current(current()));
        }
        let needs = |scope: OpScope| request.ops.iter().any(|op| op.scope() == scope);
        for (scope, expected, actual, path, what) in [
            (
                OpScope::Document,
                expect.document,
                project.document_revision,
                "expect.document",
                "pages or artboard placement",
            ),
            (
                OpScope::Library,
                expect.library,
                project.library_revision,
                "expect.library",
                "the library",
            ),
        ] {
            match expected {
                None if needs(scope) => {
                    return Err(at(
                        ErrorCode::InvalidRequest,
                        path,
                        format!(
                            "This batch changes {what}, so `{path}` must name the revision it \
                             was made against."
                        ),
                    )
                    .with_next_action(format!("Read the project and add `{path}`.")));
                }
                Some(expected) if expected != actual => {
                    let label = if scope == OpScope::Document {
                        "The document"
                    } else {
                        "The library"
                    };
                    return Err(at(
                        ErrorCode::StaleRevision,
                        path,
                        format!(
                            "{label} is at revision {actual}, but the batch expected {expected}."
                        ),
                    )
                    .with_next_action(format!(
                        "Read {} again and retry the batch against revision {actual}.",
                        label.to_lowercase()
                    ))
                    .with_current(current()));
                }
                _ => {}
            }
        }
        for (id, expected) in &expect.artboards {
            let path = format!("expect.artboards.{id}");
            let Some(artboard) = view.artboard(id) else {
                return Err(at(
                    ErrorCode::NotFound,
                    path,
                    format!("The artboard {id} does not exist."),
                ));
            };
            if artboard.revision == *expected {
                continue;
            }
            let mut error = at(
                ErrorCode::StaleRevision,
                path,
                format!(
                    "{} is at revision {}, but the batch expected {expected}.",
                    artboard.name, artboard.revision
                ),
            )
            .with_next_action(format!(
                "Read the artboard again and retry the batch against revision {}.",
                artboard.revision
            ))
            .with_current(current());
            if let Some(index) = request
                .ops
                .iter()
                .position(|op| op_artboards(view, op).contains(id))
            {
                error = error.with_op_index(index as u32);
                error.details.snippet = Some(self.snippet(view, &artboard, &request.ops[index]));
            } else {
                error.details.snippet = Some(self.snippet_of_artboard(view, &artboard));
            }
            return Err(error);
        }
        Ok(())
    }

    /// The current markup of what an op touches, so a caller with a stale
    /// view can rebuild the batch without another read.
    fn snippet(&self, view: &dyn DocumentRead, artboard: &Artboard, op: &Op) -> String {
        let roots: Vec<NodeId> = op_nodes(op)
            .into_iter()
            .filter(|id| {
                view.node(id)
                    .is_some_and(|node| node.artboard_id == artboard.id)
            })
            .collect();
        if roots.is_empty() {
            return self.snippet_of_artboard(view, artboard);
        }
        clip(
            roots
                .iter()
                .map(|id| self.tsx.print(view, id, 3))
                .collect::<Vec<_>>()
                .join("\n"),
        )
    }

    fn snippet_of_artboard(&self, view: &dyn DocumentRead, artboard: &Artboard) -> String {
        clip(
            crate::read::sorted_children(view, &artboard.id, None)
                .iter()
                .map(|node| self.tsx.print(view, &node.id, 2))
                .collect::<Vec<_>>()
                .join("\n"),
        )
    }

    fn checks(
        &self,
        staged: &Staged<'_>,
        request: &WriteRequest,
        changes: &[Change],
        nothing_changed: bool,
    ) -> Result<CheckSummary> {
        let skipped = |reason: &str| {
            CheckStatus::Skipped(CheckNotRun {
                reason: reason.to_owned(),
            })
        };
        if nothing_changed {
            return Ok(CheckSummary {
                structure: CheckStatus::Passed,
                shadcn: skipped("no_changes"),
                visual: skipped("no_changes"),
            });
        }
        if request.dry_run {
            let status = |family| match self.checker.after_commit(family) {
                unavailable @ CheckStatus::Unavailable(_) => unavailable,
                _ => skipped("dry_run"),
            };
            return Ok(CheckSummary {
                structure: CheckStatus::Passed,
                shadcn: status(CheckFamily::Shadcn),
                visual: status(CheckFamily::Visual),
            });
        }
        // The policy in force when the batch started governs it, so a batch
        // cannot relax its own checks.
        let policy = staged.base.policy();
        let required = if policy.enforcement == Enforcement::Strict {
            required_families(&policy)
        } else {
            Vec::new()
        };
        let mut status = BTreeMap::new();
        for family in [CheckFamily::Shadcn, CheckFamily::Visual] {
            if !required.contains(&family) {
                status.insert(family_key(family), self.checker.after_commit(family));
                continue;
            }
            let check = self.checker.check_staged(family, staged, changes);
            let what = match family {
                CheckFamily::Shadcn => "lint",
                CheckFamily::Visual => "render",
            };
            match &check.status {
                CheckStatus::Unavailable(_) | CheckStatus::Pending | CheckStatus::Skipped(_) => {
                    return Err(at(
                        ErrorCode::PolicyBlocked,
                        "",
                        format!(
                            "This project is in Strict mode, which needs the {what} check before \
                             saving, and that check cannot run right now."
                        ),
                    )
                    .with_next_action(
                        "Retry when checks are available, or ask a maintainer to switch the \
                         project to Guided.",
                    ));
                }
                CheckStatus::Failed(failed) if check.blocking > 0 || failed.issue_count > 0 => {
                    let count = check.blocking.max(failed.issue_count);
                    return Err(at(
                        ErrorCode::PolicyBlocked,
                        "",
                        format!(
                            "The {what} check found {count} blocking {} in this batch, and \
                             Strict mode saves nothing until they are fixed.",
                            if count == 1 { "issue" } else { "issues" }
                        ),
                    )
                    .with_next_action("Read the issues, fix them in the batch, and retry."));
                }
                _ if check.blocking > 0 => {
                    return Err(at(
                        ErrorCode::PolicyBlocked,
                        "",
                        format!(
                            "The {what} check found {} blocking issues in this batch, and Strict \
                             mode saves nothing until they are fixed.",
                            check.blocking
                        ),
                    )
                    .with_next_action("Read the issues, fix them in the batch, and retry."));
                }
                _ => {
                    status.insert(family_key(family), check.status.clone());
                }
            }
        }
        Ok(CheckSummary {
            structure: CheckStatus::Passed,
            shadcn: status.remove(&0).unwrap_or(CheckStatus::Pending),
            visual: status.remove(&1).unwrap_or(CheckStatus::Pending),
        })
    }
}

fn family_key(family: CheckFamily) -> u8 {
    match family {
        CheckFamily::Shadcn => 0,
        CheckFamily::Visual => 1,
    }
}

const MAX_SNIPPET_BYTES: usize = 4096;

fn clip(mut text: String) -> String {
    if text.len() > MAX_SNIPPET_BYTES {
        let mut end = MAX_SNIPPET_BYTES;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    text
}

fn current_revisions(view: &dyn DocumentRead, request: &WriteRequest) -> CurrentRevisions {
    let project = view.project();
    CurrentRevisions {
        generation: project.generation,
        document_revision: project.document_revision,
        library_revision: project.library_revision,
        artboards: request
            .expect
            .artboards
            .keys()
            .filter_map(|id| view.artboard(id).map(|a| (id.clone(), a.revision)))
            .collect(),
    }
}

/// Request-level checks that need no revisions.
fn check_request(
    view: &dyn DocumentRead,
    ctx: &WriteContext,
    request: &WriteRequest,
) -> Result<()> {
    if ctx.role == Role::Viewer {
        return Err(at(
            ErrorCode::PermissionDenied,
            "",
            "You can view this project but not change it.",
        )
        .with_next_action("Ask a maintainer for edit access."));
    }
    let project = view.project();
    if request.project_id != project.id {
        return Err(at(
            ErrorCode::NotFound,
            "projectId",
            format!(
                "The project {} is not the one open here.",
                request.project_id
            ),
        ));
    }
    if !request.operation_id.is_valid() {
        return Err(at(
            ErrorCode::InvalidRequest,
            "operationId",
            format!("`{}` is not an operation ID.", request.operation_id),
        ));
    }
    if request.ops.is_empty() {
        return Err(at(
            ErrorCode::InvalidRequest,
            "ops",
            "The batch has no ops.",
        ));
    }
    if request.ops.len() > MAX_OPS_PER_BATCH {
        return Err(at(
            ErrorCode::PayloadTooLarge,
            "ops",
            format!(
                "The batch has {} ops; the limit is {MAX_OPS_PER_BATCH}.",
                request.ops.len()
            ),
        )
        .with_next_action("Split it into smaller batches."));
    }
    if let Some(label) = &request.label
        && label.chars().count() > MAX_LABEL_LEN
    {
        return Err(at(
            ErrorCode::InvalidRequest,
            "label",
            format!("The label is longer than {MAX_LABEL_LEN} characters."),
        ));
    }
    for (index, op) in request.ops.iter().enumerate() {
        let tsx = match op {
            Op::InsertTsx(op) => &op.tsx,
            Op::ReplaceTsx(op) => &op.tsx,
            _ => continue,
        };
        if tsx.len() > MAX_TSX_BYTES {
            return Err(at(
                ErrorCode::PayloadTooLarge,
                format!("ops[{index}].tsx"),
                format!(
                    "This TSX is {} bytes; the limit is {MAX_TSX_BYTES}.",
                    tsx.len()
                ),
            )
            .with_op_index(index as u32)
            .with_next_action("Insert it in smaller pieces."));
        }
    }
    Ok(())
}

/// Nodes an op names directly.
fn op_nodes(op: &Op) -> Vec<NodeId> {
    match op {
        Op::InsertNodes(op) => op.parent.node_id.iter().cloned().collect(),
        Op::InsertTsx(op) => op.parent.node_id.iter().cloned().collect(),
        Op::PatchNode(op) => vec![op.node_id.clone()],
        Op::MoveNodes(op) => op
            .node_ids
            .iter()
            .chain(op.parent.node_id.iter())
            .cloned()
            .collect(),
        Op::WrapNodes(op) => op.node_ids.clone(),
        Op::UnwrapNode(op) => vec![op.node_id.clone()],
        Op::ReplaceTsx(op) => vec![op.node_id.clone()],
        Op::DeleteNodes(op) => op.node_ids.clone(),
        Op::DuplicateNodes(op) => op.node_ids.clone(),
        Op::SetInstance(op) => vec![op.node_id.clone()],
        Op::UnbindProps(op) => vec![op.node_id.clone()],
        _ => Vec::new(),
    }
}

/// Artboards an op names or reaches through the nodes it names.
fn op_artboards(view: &dyn DocumentRead, op: &Op) -> BTreeSet<ArtboardId> {
    let mut artboards: BTreeSet<ArtboardId> = op_nodes(op)
        .iter()
        .filter_map(|id| view.node(id).map(|node| node.artboard_id))
        .collect();
    match op {
        Op::InsertNodes(op) => {
            artboards.insert(op.parent.artboard_id.clone());
        }
        Op::InsertTsx(op) => {
            artboards.insert(op.parent.artboard_id.clone());
        }
        Op::MoveNodes(op) => {
            artboards.insert(op.parent.artboard_id.clone());
        }
        Op::DuplicateNodes(op) => {
            if let Some(parent) = &op.parent {
                artboards.insert(parent.artboard_id.clone());
            }
        }
        Op::UpdateArtboard(op) => {
            artboards.insert(op.artboard_id.clone());
        }
        Op::MoveArtboard(op) => {
            artboards.insert(op.artboard_id.clone());
        }
        Op::DuplicateArtboard(op) => {
            artboards.insert(op.artboard_id.clone());
        }
        Op::DeleteArtboard(op) => {
            artboards.insert(op.artboard_id.clone());
        }
        _ => {}
    }
    artboards
}

fn apply(staged: &mut Staged<'_>, op: &Op) -> Result<()> {
    match op {
        Op::InsertNodes(op) => staged.insert_nodes(op),
        Op::InsertTsx(op) => staged.insert_tsx(op),
        Op::PatchNode(op) => staged.patch_node(op),
        Op::MoveNodes(op) => staged.move_nodes(op),
        Op::WrapNodes(op) => staged.wrap_nodes(op),
        Op::UnwrapNode(op) => staged.unwrap_node(op),
        Op::ReplaceTsx(op) => staged.replace_tsx(op),
        Op::DeleteNodes(op) => staged.delete_nodes(op),
        Op::DuplicateNodes(op) => staged.duplicate_nodes(op),
        Op::SetInstance(op) => staged.set_instance(op),
        Op::UnbindProps(op) => staged.unbind_props(op),
        Op::CreateArtboard(op) => staged.create_artboard(op),
        Op::UpdateArtboard(op) => staged.update_artboard(op),
        Op::MoveArtboard(op) => staged.move_artboard(op),
        Op::DuplicateArtboard(op) => staged.duplicate_artboard(op),
        Op::DeleteArtboard(op) => staged.delete_artboard(op),
        Op::CreatePage(op) => staged.create_page(op),
        Op::RenamePage(op) => staged.rename_page(op),
        Op::MovePage(op) => staged.move_page(op),
        Op::DuplicatePage(op) => staged.duplicate_page(op),
        Op::DeletePage(op) => staged.delete_page(op),
        Op::RenameProject(op) => staged.rename_project(op),
        Op::CreateCollection(op) => staged.create_collection(op),
        Op::UpdateCollection(op) => staged.update_collection(op),
        Op::DeleteCollection(op) => staged.delete_collection(op),
        Op::AddMode(op) => staged.add_mode(op),
        Op::RenameMode(op) => staged.rename_mode(op),
        Op::RemoveMode(op) => staged.remove_mode(op),
        Op::CreateVariable(op) => staged.create_variable(op),
        Op::UpdateVariable(op) => staged.update_variable(op),
        Op::DuplicateVariable(op) => staged.duplicate_variable(op),
        Op::DeleteVariable(op) => staged.delete_variable(op),
        Op::ReplaceVariable(op) => staged.replace_variable(op),
        Op::CreateComponent(op) => staged.create_component(op),
        Op::UpdateComponent(op) => staged.update_component(op),
        Op::DeleteComponent(op) => staged.delete_component(op),
        Op::AddAsset(op) => staged.add_asset(op),
        Op::RenameAsset(op) => staged.rename_asset(op),
        Op::DeleteAsset(op) => staged.delete_asset(op),
        Op::SetPolicy(op) => staged.set_policy_op(op),
        Op::RecordException(op) => staged.record_exception(op),
        Op::RemoveException(op) => staged.remove_exception_op(op),
    }
}

/// What happens to an artboard in this write.
#[derive(Clone, Debug, PartialEq)]
#[allow(clippy::large_enum_variant)] // short-lived, one per changed artboard
enum ArtboardOut {
    /// Upserted with this final record (new revision already set).
    Upsert {
        artboard: Artboard,
        bumped: bool,
    },
    Remove,
}

/// The commit worked out from a staged batch.
struct Built {
    base_project: delight_protocol::Project,
    project: delight_protocol::Project,
    changes: Vec<Change>,
    artboards_out: BTreeMap<ArtboardId, ArtboardOut>,
    reshaped: BTreeSet<ArtboardId>,
    changed_variables: Vec<VariableId>,
    changed_components: Vec<ComponentId>,
    link: String,
    cursor: Option<CursorTarget>,
}

impl Built {
    fn is_empty(&self) -> bool {
        self.changes.is_empty()
    }

    fn result_with(
        &self,
        checks: CheckSummary,
        staged: &Staged<'_>,
        request: &WriteRequest,
    ) -> WriteResult {
        let dry_run = request.dry_run;
        let project = if dry_run {
            &self.base_project
        } else {
            &self.project
        };
        WriteResult {
            project_id: project.id.clone(),
            operation_id: request.operation_id.clone(),
            actor_id: staged.ctx.actor.id.clone(),
            generation: project.generation,
            document_revision: project.document_revision,
            library_revision: project.library_revision,
            artboards: if dry_run {
                BTreeMap::new()
            } else {
                self.artboards_out
                    .iter()
                    .filter_map(|(id, out)| match out {
                        ArtboardOut::Upsert {
                            artboard,
                            bumped: true,
                        } => Some((id.clone(), artboard.revision)),
                        _ => None,
                    })
                    .collect()
            },
            created: if dry_run {
                Vec::new()
            } else {
                staged.created.clone()
            },
            checks,
            replayed: false,
            link: if dry_run {
                DesignLink::project(project.id.clone()).to_path()
            } else {
                self.link.clone()
            },
            dry_run: None,
        }
    }
}

fn build(staged: &Staged<'_>) -> Built {
    let base = staged.base;
    let base_project = base.project();
    let actor = staged.ctx.actor.id.clone();

    // Which nodes really changed, and on which artboards.
    let mut changed_nodes = Vec::new();
    let mut content_changed: BTreeSet<ArtboardId> = BTreeSet::new();
    for key in &staged.touched {
        let Key::Node(id) = key else { continue };
        let before = base.node(id);
        let after = staged.node(id);
        if before == after {
            continue;
        }
        if let Some(node) = &before {
            content_changed.insert(node.artboard_id.clone());
        }
        if let Some(node) = &after {
            content_changed.insert(node.artboard_id.clone());
        }
        changed_nodes.push(id.clone());
    }

    // Final artboard records.
    let mut document_changed = false;
    let mut artboard_ids: Vec<ArtboardId> = Vec::new();
    for key in &staged.touched {
        if let Key::Artboard(id) = key {
            artboard_ids.push(id.clone());
        }
    }
    for id in &content_changed {
        if !artboard_ids.contains(id) {
            artboard_ids.push(id.clone());
        }
    }
    let mut artboards_out = BTreeMap::new();
    // Artboards whose own record changed, not only their revision.
    let mut reshaped: BTreeSet<ArtboardId> = BTreeSet::new();
    for id in &artboard_ids {
        let before = base.artboard(id);
        let after = staged.artboard(id);
        match (before, after) {
            (None, None) => {}
            (Some(_), None) => {
                document_changed = true;
                artboards_out.insert(id.clone(), ArtboardOut::Remove);
            }
            (None, Some(mut artboard)) => {
                document_changed = true;
                reshaped.insert(id.clone());
                artboard.revision = 1;
                artboard.last_edited_by = Some(actor.clone());
                artboards_out.insert(
                    id.clone(),
                    ArtboardOut::Upsert {
                        artboard,
                        bumped: true,
                    },
                );
            }
            (Some(before), Some(mut artboard)) => {
                let placement =
                    before.page_id != artboard.page_id || before.order != artboard.order;
                let mut same_fields = artboard.clone();
                same_fields.page_id = before.page_id.clone();
                same_fields.order = before.order.clone();
                let record_changed = same_fields != before;
                let bumped = content_changed.contains(id) || record_changed;
                if !bumped && !placement {
                    continue;
                }
                if record_changed || placement {
                    reshaped.insert(id.clone());
                }
                document_changed |= placement;
                if bumped {
                    artboard.revision = before.revision + 1;
                    artboard.last_edited_by = Some(actor.clone());
                } else {
                    artboard.revision = before.revision;
                }
                artboards_out.insert(id.clone(), ArtboardOut::Upsert { artboard, bumped });
            }
        }
    }

    // Pages and the project record.
    let mut page_changes = BTreeMap::new();
    for key in &staged.touched {
        if let Key::Page(id) = key {
            let before = base.page(id);
            let after = staged.page(id);
            if before != after {
                document_changed = true;
                page_changes.insert(id.clone(), after);
            }
        }
    }
    let renamed = staged.project.name != base_project.name;
    document_changed |= renamed;

    // The library.
    let mut library_changed = false;
    let mut changed_variables = Vec::new();
    let mut changed_components = Vec::new();
    for key in &staged.touched {
        let differs = match key {
            Key::Collection(id) => base.collection(id) != staged.collection(id),
            Key::Variable(id) => {
                let differs = base.variable(id) != staged.variable(id);
                if differs {
                    changed_variables.push(id.clone());
                }
                differs
            }
            Key::Component(id) => {
                let differs = base.component(id) != staged.component(id);
                if differs {
                    changed_components.push(id.clone());
                }
                differs
            }
            Key::Asset(id) => base.asset(id) != staged.asset(id),
            Key::Exception(id) => base.exception(id) != staged.exception(id),
            _ => false,
        };
        library_changed |= differs;
    }
    let policy_changed = staged
        .policy
        .as_ref()
        .is_some_and(|policy| *policy != base.policy());
    library_changed |= policy_changed;

    let document_revision = base_project.document_revision + u64::from(document_changed);
    let library_revision = base_project.library_revision + u64::from(library_changed);

    let mut project = staged.project.clone();
    project.document_revision = document_revision;
    project.library_revision = library_revision;

    // Changes, in the order the batch touched things.
    let mut changes = Vec::new();
    if document_changed || library_changed {
        // Filled in below, once `updated_at` is known.
        changes.push(Change::ProjectUpdated(ProjectChanged {
            project: project.clone(),
        }));
    }
    let mut emitted: BTreeSet<ArtboardId> = BTreeSet::new();
    let mut emit_artboard = |id: &ArtboardId, changes: &mut Vec<Change>| {
        if !emitted.insert(id.clone()) {
            return;
        }
        match artboards_out.get(id) {
            Some(ArtboardOut::Upsert { artboard, .. }) => {
                changes.push(Change::ArtboardUpserted(ArtboardChanged {
                    artboard: artboard.clone(),
                }));
            }
            Some(ArtboardOut::Remove) => {
                changes.push(Change::ArtboardRemoved(Removed { id: id.to_string() }));
            }
            None => {}
        }
    };
    let changed_node_set: BTreeSet<&NodeId> = changed_nodes.iter().collect();
    for key in &staged.touched {
        match key {
            Key::Page(id) => {
                if let Some(after) = page_changes.get(id) {
                    changes.push(match after {
                        Some(page) => Change::PageUpserted(PageChanged { page: page.clone() }),
                        None => Change::PageRemoved(Removed { id: id.to_string() }),
                    });
                }
            }
            Key::Artboard(id) => emit_artboard(id, &mut changes),
            Key::Node(id) => {
                if !changed_node_set.contains(id) {
                    continue;
                }
                match staged.node(id) {
                    Some(mut node) => {
                        emit_artboard(&node.artboard_id, &mut changes);
                        node.last_edited_by = Some(actor.clone());
                        node.last_edited_revision = match artboards_out.get(&node.artboard_id) {
                            Some(ArtboardOut::Upsert { artboard, .. }) => artboard.revision,
                            _ => node.last_edited_revision,
                        };
                        changes.push(Change::NodeUpserted(NodeChanged { node }));
                    }
                    None => {
                        changes.push(Change::NodeRemoved(Removed { id: id.to_string() }));
                    }
                }
            }
            Key::Collection(id) => {
                let after = staged.collection(id);
                if base.collection(id) != after {
                    changes.push(match after {
                        Some(collection) => {
                            Change::CollectionUpserted(CollectionChanged { collection })
                        }
                        None => Change::CollectionRemoved(Removed { id: id.to_string() }),
                    });
                }
            }
            Key::Variable(id) => {
                let after = staged.variable(id);
                if base.variable(id) != after {
                    changes.push(match after {
                        Some(mut variable) => {
                            variable.revision = library_revision;
                            Change::VariableUpserted(VariableChanged { variable })
                        }
                        None => Change::VariableRemoved(Removed { id: id.to_string() }),
                    });
                }
            }
            Key::Component(id) => {
                let after = staged.component(id);
                if base.component(id) != after {
                    changes.push(match after {
                        Some(mut component) => {
                            component.revision = library_revision;
                            Change::ComponentUpserted(ComponentChanged {
                                component: Box::new(component),
                            })
                        }
                        None => Change::ComponentRemoved(Removed { id: id.to_string() }),
                    });
                }
            }
            Key::Asset(id) => {
                let after = staged.asset(id);
                if base.asset(id) != after {
                    changes.push(match after {
                        Some(asset) => Change::AssetUpserted(AssetChanged { asset }),
                        None => Change::AssetRemoved(Removed { id: id.to_string() }),
                    });
                }
            }
            Key::Exception(id) => {
                let after = staged.exception(id);
                if base.exception(id) != after {
                    changes.push(match after {
                        Some(mut exception) => {
                            exception.revision = library_revision;
                            Change::ExceptionUpserted(ExceptionChanged { exception })
                        }
                        None => Change::ExceptionRemoved(Removed { id: id.to_string() }),
                    });
                }
            }
        }
    }
    // Artboards whose nodes changed but that were never touched directly
    // were emitted with their first node; anything left goes last.
    for id in artboards_out.keys().cloned().collect::<Vec<_>>() {
        emit_artboard(&id, &mut changes);
    }
    if policy_changed && let Some(policy) = &staged.policy {
        changes.push(Change::PolicyUpdated(PolicyChanged {
            policy: policy.clone(),
        }));
    }

    if !changes.is_empty() {
        project.updated_at = staged.ctx.now.clone();
        if let Some(Change::ProjectUpdated(changed)) = changes.first_mut() {
            changed.project = project.clone();
        }
    }

    // Where to look: the first artboard with created or changed layers.
    let link = link_for(staged, &project, &changed_nodes, &artboards_out);
    let created_nodes = created_nodes(staged);
    let cursor = created_nodes
        .iter()
        .chain(changed_nodes.iter())
        .find_map(|id| staged.node(id))
        .map(|node| {
            CursorTarget::Node(CursorNode {
                artboard_id: node.artboard_id,
                node_id: node.id,
            })
        });

    Built {
        base_project,
        project,
        changes,
        artboards_out,
        reshaped,
        changed_variables,
        changed_components,
        link,
        cursor,
    }
}

const MAX_LINK_NODES: usize = 20;

/// Nodes the batch created, in creation order.
fn created_nodes(staged: &Staged<'_>) -> Vec<NodeId> {
    staged
        .created
        .iter()
        .filter(|created| created.kind == delight_protocol::EntityKind::Node)
        .filter_map(|created| NodeId::parse(&created.id).ok())
        .collect()
}

fn link_for(
    staged: &Staged<'_>,
    project: &delight_protocol::Project,
    changed_nodes: &[NodeId],
    artboards_out: &BTreeMap<ArtboardId, ArtboardOut>,
) -> String {
    let mut link = DesignLink::project(project.id.clone());
    let created = created_nodes(staged);
    let first_node = created
        .iter()
        .chain(changed_nodes.iter())
        .find_map(|id| staged.node(id));
    let artboard = match first_node {
        Some(node) => staged.artboard(&node.artboard_id),
        None => staged.touched.iter().find_map(|key| match key {
            Key::Artboard(id) => match artboards_out.get(id) {
                Some(ArtboardOut::Upsert { artboard, .. }) => Some(artboard.clone()),
                _ => None,
            },
            _ => None,
        }),
    };
    if let Some(artboard) = artboard {
        link.page_id = Some(artboard.page_id.clone());
        let mut node_ids: Vec<NodeId> = Vec::new();
        for id in created.iter().chain(changed_nodes.iter()) {
            if node_ids.len() == MAX_LINK_NODES {
                break;
            }
            if node_ids.contains(id) {
                continue;
            }
            if staged
                .node(id)
                .is_some_and(|node| node.artboard_id == artboard.id)
            {
                node_ids.push(id.clone());
            }
        }
        link.node_ids = node_ids;
        link.artboard_id = Some(artboard.id);
    } else if let Some(page) = staged.touched.iter().find_map(|key| match key {
        Key::Page(id) => staged.page(id),
        _ => None,
    }) {
        link.page_id = Some(page.id);
    }
    link.to_path()
}

fn dry_run_report(staged: &Staged<'_>, built: &Built) -> DryRunReport {
    let mut affected_definitions: Vec<ComponentId> = built.changed_components.clone();
    let mut css_names: Vec<String> = Vec::new();
    for id in &built.changed_variables {
        for variable in [staged.base.variable(id), staged.variable(id)]
            .into_iter()
            .flatten()
        {
            if !css_names.contains(&variable.css_name) {
                css_names.push(variable.css_name);
            }
        }
    }
    if !css_names.is_empty() {
        for definition in staged.components() {
            if affected_definitions.contains(&definition.id) {
                continue;
            }
            let mut text = format!("{} {}", definition.tsx, definition.base_classes);
            for axis in &definition.variants {
                for option in &axis.options {
                    text.push(' ');
                    text.push_str(&option.classes);
                }
            }
            if css_names.iter().any(|name| uses_css_name(&text, name)) {
                affected_definitions.push(definition.id);
            }
        }
    }
    affected_definitions.sort();
    affected_definitions.dedup();

    let mut affected_artboards: BTreeSet<ArtboardId> =
        built.artboards_out.keys().cloned().collect();
    let mut affected_instances = 0u64;
    let mut likely_conflicts = Vec::new();
    for id in &affected_definitions {
        let instances = staged.base.component_instances(id);
        affected_instances += instances.len() as u64;
        let definition = staged.component(id);
        for node_id in instances {
            let Some(node) = staged.base.node(&node_id) else {
                continue;
            };
            affected_artboards.insert(node.artboard_id.clone());
            let Some(definition) = &definition else {
                likely_conflicts.push(LikelyConflict {
                    node_id: Some(node.id.clone()),
                    property: None,
                    reason: format!(
                        "{} is an instance of a component this batch deletes.",
                        node.name
                    ),
                });
                continue;
            };
            for key in node.props.keys() {
                if check_override(definition, key, "").is_err() {
                    likely_conflicts.push(LikelyConflict {
                        node_id: Some(node.id.clone()),
                        property: Some(key.as_str().to_owned()),
                        reason: format!(
                            "{} overrides `{}`, which {} no longer lets instances override, so \
                             the override would be dropped.",
                            node.name,
                            key.as_str(),
                            definition.name
                        ),
                    });
                }
            }
        }
    }
    for id in &built.changed_variables {
        for node_id in staged.base.variable_bindings(id) {
            if let Some(node) = staged.base.node(&node_id) {
                affected_artboards.insert(node.artboard_id);
            }
        }
    }
    let mut affected_variables = built.changed_variables.clone();
    affected_variables.sort();
    affected_variables.dedup();
    DryRunReport {
        affected_definitions,
        affected_variables,
        affected_artboards: affected_artboards.into_iter().collect(),
        affected_instances,
        likely_conflicts,
    }
}

/// Whether CSS or TSX text refers to a custom property by its whole name
/// (so `--radius` does not match `--radius-lg`).
fn uses_css_name(text: &str, name: &str) -> bool {
    let is_name_char = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    text.match_indices(name).any(|(index, _)| {
        let before = text[..index].chars().next_back();
        let after = text[index + name.len()..].chars().next();
        !before.is_some_and(is_name_char) && !after.is_some_and(is_name_char)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn css_names_match_whole_names() {
        assert!(uses_css_name("rounded-[var(--radius)]", "--radius"));
        assert!(uses_css_name("bg-(--action-primary)", "--action-primary"));
        assert!(!uses_css_name("rounded-[var(--radius-lg)]", "--radius"));
        assert!(!uses_css_name("p-4", "--radius"));
    }

    #[test]
    fn snippets_are_clipped_on_char_boundaries() {
        let text = "é".repeat(MAX_SNIPPET_BYTES);
        let clipped = clip(text);
        assert!(clipped.len() <= MAX_SNIPPET_BYTES);
        assert!(clipped.is_char_boundary(clipped.len()));
    }
}
