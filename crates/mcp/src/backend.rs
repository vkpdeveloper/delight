//! What the tools need from the rest of Delight.
//!
//! [`Backend`] is the seam between the MCP tools and the runtime. Wave 2
//! (W2-01) implements it over the write engine, the `.delight` store, the
//! sync hub, the lint runner, the renderer and the exporter; until then
//! [`crate::MemoryBackend`] stands in. Reads return whole records and the
//! tools do the bounding, paging and searching; methods with a default
//! implementation can be overridden when the runtime has a faster way.
//!
//! Every method returns [`ProtocolError`] on failure, with the stable codes
//! of the contracts (`not_found`, `stale_revision`, `locked`, …). Checks the
//! runtime cannot perform return [`Availability::Unavailable`] with a
//! reason, never a pass.

use crate::util::error;
use delight_protocol::mcp::{
    ExportInput, InspectInput, ProjectSummary, RenderResult, SharedSelection,
};
use delight_protocol::{
    Actor, AgentSessionId, Artboard, ArtboardId, Asset, AssetId, CheckSummary, Checkpoint,
    CheckpointId, Comparison, ComponentId, ErrorCode, Expectations, Generation, HistoryEntry,
    Issue, Library, Node, NodeId, OperationId, Page, PageId, Policy, Project, ProjectId,
    ProtocolError, RecoverMode, RestorePlan, VersionRef, WriteRequest, WriteResult,
};
use std::collections::BTreeMap;

pub type BackendResult<T> = Result<T, ProtocolError>;

/// The outcome of a check or service the runtime may not have.
#[derive(Clone, Debug, PartialEq)]
pub enum Availability<T> {
    Available(T),
    /// The check could not run; `reason` says why, such as
    /// `render_unavailable` or `lint_runner_missing`.
    Unavailable {
        reason: String,
    },
}

impl<T> Availability<T> {
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self::Unavailable {
            reason: reason.into(),
        }
    }
}

/// The scope a lint run covers. Neither set means the whole project.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LintScope {
    pub artboard_id: Option<ArtboardId>,
    pub node_id: Option<NodeId>,
}

/// What a lint run found.
#[derive(Clone, Debug, PartialEq)]
pub struct LintRun {
    pub issues: Vec<Issue>,
    pub checks: CheckSummary,
}

/// An asset upload, already decoded.
#[derive(Clone, Debug, PartialEq)]
pub struct AssetUpload<'a> {
    pub project_id: &'a ProjectId,
    pub name: &'a str,
    pub mime: &'a str,
    pub bytes: &'a [u8],
    pub operation_id: &'a OperationId,
    pub expect: &'a Expectations,
}

/// A request to save a named checkpoint.
#[derive(Clone, Debug, PartialEq)]
pub struct CheckpointRequest<'a> {
    pub project_id: &'a ProjectId,
    pub name: &'a str,
    pub note: &'a str,
    pub operation_id: Option<&'a OperationId>,
}

/// A request to copy one historical artboard into the current project.
#[derive(Clone, Debug, PartialEq)]
pub struct RecoverRequest<'a> {
    pub project_id: &'a ProjectId,
    pub checkpoint_id: &'a CheckpointId,
    pub artboard_id: &'a ArtboardId,
    pub page_id: &'a PageId,
    pub mode: RecoverMode,
    pub operation_id: &'a OperationId,
    pub expect: &'a Expectations,
}

/// What `history undo` and `history redo` would act on for one session.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct UndoTargets {
    pub next_undo: Option<HistoryEntry>,
    pub next_redo: Option<HistoryEntry>,
}

/// Everything the MCP tools read from or ask of the runtime.
pub trait Backend: Send + Sync {
    // ---- Projects ----

    /// Projects the runtime knows, open or not.
    fn list_projects(&self) -> BackendResult<Vec<ProjectSummary>>;
    /// Opens a `.delight` file from the runtime's project directory.
    fn open_project(&self, file_name: &str) -> BackendResult<ProjectSummary>;
    /// Creates a project, optionally from the bundled starter library.
    fn create_project(
        &self,
        name: &str,
        starter: bool,
        actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary>;
    fn rename_project(
        &self,
        project: &ProjectId,
        name: &str,
        actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary>;
    fn duplicate_project(
        &self,
        project: &ProjectId,
        name: Option<&str>,
        actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary>;
    /// Writes a standalone copy of the project file.
    fn export_project_copy(
        &self,
        project: &ProjectId,
        name: Option<&str>,
    ) -> BackendResult<ProjectSummary>;
    fn close_project(&self, project: &ProjectId) -> BackendResult<ProjectSummary>;

    // ---- Reads ----

    fn project(&self, project: &ProjectId) -> BackendResult<Project>;
    /// Pages in order.
    fn pages(&self, project: &ProjectId) -> BackendResult<Vec<Page>>;
    /// Artboards in page order, then artboard order; only `page` when given.
    fn artboards(&self, project: &ProjectId, page: Option<&PageId>)
    -> BackendResult<Vec<Artboard>>;
    /// Every node of one artboard, in any order.
    fn nodes(&self, project: &ProjectId, artboard: &ArtboardId) -> BackendResult<Vec<Node>>;
    fn library(&self, project: &ProjectId) -> BackendResult<Library>;
    fn policy(&self, project: &ProjectId) -> BackendResult<Policy>;
    /// Every recorded issue, in any status.
    fn issues(&self, project: &ProjectId) -> BackendResult<Vec<Issue>>;
    /// What people have selected and shared right now.
    fn selections(&self, project: &ProjectId) -> BackendResult<Vec<SharedSelection>>;
    /// The activity log, oldest first.
    fn history(&self, project: &ProjectId) -> BackendResult<Vec<HistoryEntry>>;
    /// Checkpoints, oldest first.
    fn checkpoints(&self, project: &ProjectId) -> BackendResult<Vec<Checkpoint>>;

    /// One artboard.
    fn artboard(&self, project: &ProjectId, artboard: &ArtboardId) -> BackendResult<Artboard> {
        self.artboards(project, None)?
            .into_iter()
            .find(|candidate| candidate.id == *artboard)
            .ok_or_else(|| crate::util::not_found("artboard", artboard.as_str()))
    }

    /// The artboard holding `node`, if it exists.
    fn locate_node(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Option<ArtboardId>> {
        for artboard in self.artboards(project, None)? {
            if self
                .nodes(project, &artboard.id)?
                .iter()
                .any(|candidate| candidate.id == *node)
            {
                return Ok(Some(artboard.id));
            }
        }
        Ok(None)
    }

    /// One node, if it exists.
    fn node(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Option<Node>> {
        let Some(artboard) = self.locate_node(project, node)? else {
            return Ok(None);
        };
        Ok(self
            .nodes(project, &artboard)?
            .into_iter()
            .find(|candidate| candidate.id == *node))
    }

    /// A node and every node under it, or nothing when it does not exist.
    fn node_subtree(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Vec<Node>> {
        let Some(artboard) = self.locate_node(project, node)? else {
            return Ok(Vec::new());
        };
        let nodes = self.nodes(project, &artboard)?;
        let mut below: BTreeMap<NodeId, Vec<Node>> = BTreeMap::new();
        let mut root = None;
        for candidate in nodes {
            if candidate.id == *node {
                root = Some(candidate);
            } else if let Some(parent) = candidate.parent_id.clone() {
                below.entry(parent).or_default().push(candidate);
            }
        }
        let mut out = Vec::new();
        let mut next: Vec<Node> = root.into_iter().collect();
        while let Some(current) = next.pop() {
            if let Some(children) = below.remove(&current.id) {
                next.extend(children);
            }
            out.push(current);
        }
        Ok(out)
    }

    /// How many linked instances each component has.
    fn instance_counts(&self, project: &ProjectId) -> BackendResult<BTreeMap<ComponentId, u64>> {
        let mut counts = BTreeMap::new();
        for artboard in self.artboards(project, None)? {
            for node in self.nodes(project, &artboard.id)? {
                if let Some(instance) = node.instance {
                    *counts.entry(instance.component_id).or_insert(0) += 1;
                }
            }
        }
        Ok(counts)
    }

    // ---- Agents ----

    /// Agent actors registered in the project, including earlier
    /// declarations of the same session.
    fn agents(&self, project: &ProjectId) -> BackendResult<Vec<Actor>>;
    /// Remembers an agent actor so its name and color stay taken and its
    /// attribution resolves.
    fn register_agent(&self, project: &ProjectId, actor: &Actor) -> BackendResult<()>;
    /// Picks an agent's actor and registers it in one step: `assign` gets
    /// the project's registered agents and returns the actor, which is
    /// registered unless it equals `previous`. A backend that serves several
    /// sessions at once overrides this so that two sessions declaring at the
    /// same moment can't both take the same name.
    fn claim_agent(
        &self,
        project: &ProjectId,
        previous: Option<&Actor>,
        assign: &dyn Fn(&[Actor]) -> Actor,
    ) -> BackendResult<Actor> {
        let others = self.agents(project)?;
        let actor = assign(&others);
        if previous != Some(&actor) {
            self.register_agent(project, &actor)?;
        }
        Ok(actor)
    }

    // ---- Writes ----

    /// Validates and commits (or dry-runs) one atomic batch as `actor`.
    /// Replays return the stored result with `replayed: true`.
    fn write(&self, request: &WriteRequest, actor: &Actor) -> BackendResult<WriteResult>;
    /// Stores uploaded bytes and registers the asset, reusing an existing
    /// asset with the same content hash.
    fn upload_asset(
        &self,
        upload: &AssetUpload<'_>,
        actor: &Actor,
    ) -> BackendResult<(Asset, WriteResult)>;
    /// Where the runtime serves an asset's bytes.
    fn asset_url(&self, project: &ProjectId, asset: &AssetId) -> String {
        format!("/assets/{project}/{asset}")
    }

    /// Undoes the session's latest undoable write as a new write.
    fn undo(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
        operation_id: &OperationId,
        actor: &Actor,
    ) -> BackendResult<WriteResult>;
    /// Reapplies the session's latest undone write as a new write.
    fn redo(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
        operation_id: &OperationId,
        actor: &Actor,
    ) -> BackendResult<WriteResult>;
    /// What undo and redo would act on next for the session.
    fn undo_targets(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
    ) -> BackendResult<UndoTargets> {
        let next_undo = self.history(project)?.into_iter().rev().find(|entry| {
            entry.undoable
                && entry
                    .actor
                    .agent
                    .as_ref()
                    .is_some_and(|agent| agent.session_id == *session)
        });
        Ok(UndoTargets {
            next_undo,
            next_redo: None,
        })
    }

    // ---- Checkpoints ----

    fn create_checkpoint(
        &self,
        request: &CheckpointRequest<'_>,
        actor: &Actor,
    ) -> BackendResult<Checkpoint>;
    fn compare(
        &self,
        project: &ProjectId,
        from: &VersionRef,
        to: &VersionRef,
    ) -> BackendResult<Comparison>;
    fn plan_restore(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
    ) -> BackendResult<RestorePlan>;
    /// Restores a checkpoint; fails with `stale_generation` unless
    /// `expected_generation` is current.
    fn restore(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
        expected_generation: Generation,
        actor: &Actor,
    ) -> BackendResult<WriteResult>;
    fn recover(&self, request: &RecoverRequest<'_>, actor: &Actor) -> BackendResult<WriteResult>;
    /// Deletes a checkpoint and returns the bytes freed.
    fn delete_checkpoint(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
        actor: &Actor,
    ) -> BackendResult<u64>;

    // ---- Checks, printing and export ----

    /// Renders the artboard for every width, mode selection and state in
    /// `input` (already filled with defaults).
    fn inspect(
        &self,
        input: &InspectInput,
        artboard: &Artboard,
    ) -> BackendResult<Availability<Vec<RenderResult>>> {
        let _ = (input, artboard);
        Ok(Availability::unavailable(
            "render_unavailable: no renderer is attached to this runtime",
        ))
    }

    /// Runs the lint checks on a scope.
    fn lint(&self, project: &ProjectId, scope: &LintScope) -> BackendResult<Availability<LintRun>> {
        let _ = (project, scope);
        Ok(Availability::unavailable(
            "lint_runner_missing: no lint runner is attached to this runtime",
        ))
    }

    /// Prints `nodes` (a bounded subtree of `artboard`, roots first in
    /// `roots`) as the TSX subset, with `data-id` on every element.
    fn print_tsx(
        &self,
        project: &ProjectId,
        artboard: &Artboard,
        nodes: &[Node],
        roots: &[NodeId],
    ) -> BackendResult<Availability<String>> {
        let _ = (project, artboard, nodes, roots);
        Ok(Availability::unavailable(
            "tsx_printer_missing: no TSX printer is attached to this runtime",
        ))
    }

    /// React, design system, PNG and `.delight` exports. TSX exports are
    /// built by the tools from [`Backend::print_tsx`].
    fn export(&self, input: &ExportInput) -> BackendResult<crate::backend::ExportFiles> {
        let _ = input;
        let mut error = error(
            ErrorCode::UnsupportedFormat,
            "This runtime cannot produce that export yet.",
        );
        error.details.next_action =
            Some("Export `tsx` instead, or try again on a newer runtime.".into());
        Err(error)
    }
}

/// Files and manifest of an export, before the tools attach open issues.
pub type ExportFiles = delight_protocol::mcp::ExportOutput;
