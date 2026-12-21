//! Undo and redo per actor for agents (W2-06).
//!
//! [`Undoable`] wraps the runtime's [`Backend`] for the MCP tools. Every
//! committed `write` is recorded by `delight_undo` as a step owned by the
//! writer's MCP session, and `history undo` / `history redo` walk only that
//! session's steps. An undo is a new write made of inverse operations that
//! leave everyone else's later edits alone; when someone else changed the
//! same property afterwards, it stops with a `conflict` that names them.
//!
//! The person's own undo runs in the editor (`apps/editor/src/features/undo`),
//! because editor writes go straight to the runtime over the live channel.
//! Every other method passes through unchanged.

use delight_mcp::backend::ExportFiles;
use delight_mcp::{
    AssetUpload, Availability, Backend, BackendResult, CheckpointRequest, LintRun, LintScope,
    RecoverRequest, UndoTargets,
};
use delight_protocol::mcp::{
    ExportInput, InspectInput, ProjectSummary, RenderResult, SharedSelection,
};
use delight_protocol::{
    Actor, ActorId, AgentSessionId, Artboard, ArtboardId, Asset, AssetId, Checkpoint, CheckpointId,
    Comparison, ComponentDefinition, ComponentId, Generation, HistoryEntry, Issue, Library, Node,
    NodeId, OperationId, Page, PageId, Policy, Project, ProjectId, ProtocolError, RestorePlan,
    Variable, VersionRef, WriteRequest, WriteResult,
};
use delight_undo::{Source, StepInfo, UndoService};
use std::collections::{BTreeMap, HashMap};

/// The undo stack owner for an MCP session.
fn session_owner(session: &AgentSessionId) -> String {
    format!("session:{}", session.as_str())
}

/// The undo stack owner for whoever wrote: an agent's session, or the
/// actor itself (people writing through the tools, the runtime).
fn owner_of(actor: &Actor) -> String {
    match &actor.agent {
        Some(agent) => session_owner(&agent.session_id),
        None => format!("actor:{}", actor.id.as_str()),
    }
}

/// A backend whose writes can be undone per session.
pub struct Undoable<B> {
    inner: B,
    service: UndoService,
}

impl<B: Backend> Undoable<B> {
    pub fn new(inner: B) -> Self {
        Self {
            inner,
            service: UndoService::default(),
        }
    }

    fn reader<'a>(&'a self, project: &'a ProjectId) -> Reader<'a, B> {
        Reader {
            backend: &self.inner,
            project,
        }
    }

    /// The history entry a step ends with, marked with whether it can run.
    fn entry_for(history: &[HistoryEntry], info: Option<StepInfo>) -> Option<HistoryEntry> {
        let info = info?;
        let mut entry = history
            .iter()
            .rev()
            .find(|entry| entry.operation_id == info.operation_id)?
            .clone();
        entry.undoable = info.undoable;
        Some(entry)
    }
}

/// The runtime's records of one project, as `delight_undo` reads them.
struct Reader<'a, B> {
    backend: &'a B,
    project: &'a ProjectId,
}

impl<B: Backend> Source for Reader<'_, B> {
    fn project(&self) -> Result<Project, ProtocolError> {
        self.backend.project(self.project)
    }

    fn pages(&self) -> Result<Vec<Page>, ProtocolError> {
        self.backend.pages(self.project)
    }

    fn artboards(&self) -> Result<Vec<Artboard>, ProtocolError> {
        self.backend.artboards(self.project, None)
    }

    fn nodes(&self, artboard: &ArtboardId) -> Result<Vec<Node>, ProtocolError> {
        self.backend.nodes(self.project, artboard)
    }

    fn locate_node(&self, node: &NodeId) -> Result<Option<ArtboardId>, ProtocolError> {
        self.backend.locate_node(self.project, node)
    }

    fn node(&self, node: &NodeId) -> Result<Option<Node>, ProtocolError> {
        self.backend.node(self.project, node)
    }

    fn subtree(&self, node: &NodeId) -> Result<Vec<Node>, ProtocolError> {
        self.backend.node_subtree(self.project, node)
    }

    fn variables(&self) -> Result<Vec<Variable>, ProtocolError> {
        Ok(self.backend.library(self.project)?.variables)
    }

    fn component(&self, id: &ComponentId) -> Result<Option<ComponentDefinition>, ProtocolError> {
        Ok(self
            .backend
            .library(self.project)?
            .components
            .into_iter()
            .find(|component| component.id == *id))
    }

    fn actor(&self, id: &ActorId) -> Option<Actor> {
        if let Some(agent) = self
            .backend
            .agents(self.project)
            .ok()?
            .into_iter()
            .find(|actor| actor.id == *id)
        {
            return Some(agent);
        }
        self.backend
            .history(self.project)
            .ok()?
            .into_iter()
            .rev()
            .find(|entry| entry.actor.id == *id)
            .map(|entry| entry.actor)
    }
}

impl<B: Backend> Backend for Undoable<B> {
    fn list_projects(&self) -> BackendResult<Vec<ProjectSummary>> {
        self.inner.list_projects()
    }

    fn open_project(&self, file_name: &str) -> BackendResult<ProjectSummary> {
        self.inner.open_project(file_name)
    }

    fn create_project(
        &self,
        name: &str,
        starter: bool,
        actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        self.inner.create_project(name, starter, actor)
    }

    fn rename_project(
        &self,
        project: &ProjectId,
        name: &str,
        actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        self.inner.rename_project(project, name, actor)
    }

    fn duplicate_project(
        &self,
        project: &ProjectId,
        name: Option<&str>,
        actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        self.inner.duplicate_project(project, name, actor)
    }

    fn export_project_copy(
        &self,
        project: &ProjectId,
        name: Option<&str>,
    ) -> BackendResult<ProjectSummary> {
        self.inner.export_project_copy(project, name)
    }

    fn close_project(&self, project: &ProjectId) -> BackendResult<ProjectSummary> {
        self.inner.close_project(project)
    }

    fn project(&self, project: &ProjectId) -> BackendResult<Project> {
        self.inner.project(project)
    }

    fn pages(&self, project: &ProjectId) -> BackendResult<Vec<Page>> {
        self.inner.pages(project)
    }

    fn artboards(
        &self,
        project: &ProjectId,
        page: Option<&PageId>,
    ) -> BackendResult<Vec<Artboard>> {
        self.inner.artboards(project, page)
    }

    fn nodes(&self, project: &ProjectId, artboard: &ArtboardId) -> BackendResult<Vec<Node>> {
        self.inner.nodes(project, artboard)
    }

    fn library(&self, project: &ProjectId) -> BackendResult<Library> {
        self.inner.library(project)
    }

    fn policy(&self, project: &ProjectId) -> BackendResult<Policy> {
        self.inner.policy(project)
    }

    fn issues(&self, project: &ProjectId) -> BackendResult<Vec<Issue>> {
        self.inner.issues(project)
    }

    fn selections(&self, project: &ProjectId) -> BackendResult<Vec<SharedSelection>> {
        self.inner.selections(project)
    }

    /// The activity log, with each agent write marked undoable only while
    /// its session can still undo it.
    fn history(&self, project: &ProjectId) -> BackendResult<Vec<HistoryEntry>> {
        let mut entries = self.inner.history(project)?;
        let mut held: HashMap<String, Vec<OperationId>> = HashMap::new();
        for entry in &mut entries {
            let Some(agent) = &entry.actor.agent else {
                continue;
            };
            let owner = session_owner(&agent.session_id);
            let ids = held.entry(owner).or_insert_with_key(|owner| {
                self.service
                    .steps(project, owner)
                    .0
                    .into_iter()
                    .filter(|step| step.refused.is_none())
                    .flat_map(|step| step.operation_ids)
                    .collect()
            });
            entry.undoable = ids.contains(&entry.operation_id);
        }
        Ok(entries)
    }

    fn checkpoints(&self, project: &ProjectId) -> BackendResult<Vec<Checkpoint>> {
        self.inner.checkpoints(project)
    }

    fn artboard(&self, project: &ProjectId, artboard: &ArtboardId) -> BackendResult<Artboard> {
        self.inner.artboard(project, artboard)
    }

    fn locate_node(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Option<ArtboardId>> {
        self.inner.locate_node(project, node)
    }

    fn instance_counts(&self, project: &ProjectId) -> BackendResult<BTreeMap<ComponentId, u64>> {
        self.inner.instance_counts(project)
    }

    fn node(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Option<Node>> {
        self.inner.node(project, node)
    }

    fn node_subtree(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Vec<Node>> {
        self.inner.node_subtree(project, node)
    }

    fn agents(&self, project: &ProjectId) -> BackendResult<Vec<Actor>> {
        self.inner.agents(project)
    }

    fn register_agent(&self, project: &ProjectId, actor: &Actor) -> BackendResult<()> {
        self.inner.register_agent(project, actor)
    }

    fn claim_agent(
        &self,
        project: &ProjectId,
        previous: Option<&Actor>,
        assign: &dyn Fn(&[Actor]) -> Actor,
    ) -> BackendResult<Actor> {
        self.inner.claim_agent(project, previous, assign)
    }

    /// Commits the write and records it as the writer's newest undo step.
    fn write(&self, request: &WriteRequest, actor: &Actor) -> BackendResult<WriteResult> {
        let reader = self.reader(&request.project_id);
        let capture = self.service.begin(&reader, request);
        let result = self.inner.write(request, actor)?;
        if let Some(capture) = capture {
            self.service
                .record(&reader, &owner_of(actor), actor, capture, &result);
        }
        Ok(result)
    }

    fn upload_asset(
        &self,
        upload: &AssetUpload<'_>,
        actor: &Actor,
    ) -> BackendResult<(Asset, WriteResult)> {
        self.inner.upload_asset(upload, actor)
    }

    fn asset_url(&self, project: &ProjectId, asset: &AssetId) -> String {
        self.inner.asset_url(project, asset)
    }

    fn undo(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
        operation_id: &OperationId,
        actor: &Actor,
    ) -> BackendResult<WriteResult> {
        let reader = self.reader(project);
        self.service.undo(
            &reader,
            project,
            &session_owner(session),
            actor,
            operation_id,
            |request| self.inner.write(request, actor),
        )
    }

    fn redo(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
        operation_id: &OperationId,
        actor: &Actor,
    ) -> BackendResult<WriteResult> {
        let reader = self.reader(project);
        self.service.redo(
            &reader,
            project,
            &session_owner(session),
            actor,
            operation_id,
            |request| self.inner.write(request, actor),
        )
    }

    fn undo_targets(
        &self,
        project: &ProjectId,
        session: &AgentSessionId,
    ) -> BackendResult<UndoTargets> {
        let reader = self.reader(project);
        let targets = self
            .service
            .targets(&reader, project, &session_owner(session));
        if targets.next_undo.is_none() && targets.next_redo.is_none() {
            return Ok(UndoTargets::default());
        }
        let history = self.inner.history(project)?;
        Ok(UndoTargets {
            next_undo: Self::entry_for(&history, targets.next_undo),
            next_redo: Self::entry_for(&history, targets.next_redo),
        })
    }

    fn create_checkpoint(
        &self,
        request: &CheckpointRequest<'_>,
        actor: &Actor,
    ) -> BackendResult<Checkpoint> {
        self.inner.create_checkpoint(request, actor)
    }

    fn compare(
        &self,
        project: &ProjectId,
        from: &VersionRef,
        to: &VersionRef,
    ) -> BackendResult<Comparison> {
        self.inner.compare(project, from, to)
    }

    fn plan_restore(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
    ) -> BackendResult<RestorePlan> {
        self.inner.plan_restore(project, checkpoint)
    }

    /// Restores a checkpoint and forgets every undo step of the project,
    /// since none of them applies to the restored state.
    fn restore(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
        expected_generation: Generation,
        actor: &Actor,
    ) -> BackendResult<WriteResult> {
        let result = self
            .inner
            .restore(project, checkpoint, expected_generation, actor)?;
        self.service.clear_project(project);
        Ok(result)
    }

    fn recover(&self, request: &RecoverRequest<'_>, actor: &Actor) -> BackendResult<WriteResult> {
        self.inner.recover(request, actor)
    }

    fn delete_checkpoint(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
        actor: &Actor,
    ) -> BackendResult<u64> {
        self.inner.delete_checkpoint(project, checkpoint, actor)
    }

    fn inspect(
        &self,
        input: &InspectInput,
        artboard: &Artboard,
    ) -> BackendResult<Availability<Vec<RenderResult>>> {
        self.inner.inspect(input, artboard)
    }

    fn lint(&self, project: &ProjectId, scope: &LintScope) -> BackendResult<Availability<LintRun>> {
        self.inner.lint(project, scope)
    }

    fn print_tsx(
        &self,
        project: &ProjectId,
        artboard: &Artboard,
        nodes: &[Node],
        roots: &[NodeId],
    ) -> BackendResult<Availability<String>> {
        self.inner.print_tsx(project, artboard, nodes, roots)
    }

    fn export(&self, input: &ExportInput) -> BackendResult<ExportFiles> {
        self.inner.export(input)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_mcp::{AgentSession, McpTools};
    use delight_protocol::{ActorKind, ClientInfo, ErrorCode};
    use delight_runtime::seed::{atom, seed_atom};
    use delight_runtime::{Role, Runtime, RuntimeConfig};
    use serde_json::{Value, json};

    struct Env {
        _dir: tempfile::TempDir,
        runtime: Runtime,
        tools: McpTools<Undoable<Runtime>>,
    }

    fn env() -> Env {
        let dir = tempfile::tempdir().expect("temp dir");
        seed_atom(dir.path()).expect("seed the Atom project");
        let runtime = Runtime::new(RuntimeConfig::new(dir.path())).expect("start the runtime");
        let tools = McpTools::new(Undoable::new(runtime.clone()));
        Env {
            _dir: dir,
            runtime,
            tools,
        }
    }

    fn project() -> ProjectId {
        ProjectId(atom::PROJECT.into())
    }

    fn session() -> AgentSession {
        AgentSession::new(
            AgentSessionId::generate(),
            ClientInfo {
                name: "test-client".into(),
                version: "1.0.0".into(),
            },
        )
    }

    fn call(env: &Env, session: &mut AgentSession, tool: &str, args: Value) -> Value {
        let result = env
            .tools
            .call_tool(tool, args.clone(), session)
            .unwrap_or_else(|unknown| panic!("unknown tool {unknown:?}"));
        if let Some(error) = result.error() {
            panic!("`{tool}` failed: {error:?}\nargs: {args}");
        }
        result.structured_content
    }

    fn call_err(env: &Env, session: &mut AgentSession, tool: &str, args: Value) -> ProtocolError {
        env.tools
            .call_tool(tool, args.clone(), session)
            .unwrap_or_else(|unknown| panic!("unknown tool {unknown:?}"))
            .error()
            .unwrap_or_else(|| panic!("`{tool}` should have failed\nargs: {args}"))
    }

    fn declare(env: &Env, session: &mut AgentSession) {
        call(
            env,
            session,
            "context",
            json!({
                "projectId": atom::PROJECT,
                "agent": { "model": "test-model", "reasoningEffort": "low" },
            }),
        );
    }

    fn revision(env: &Env) -> u64 {
        env.runtime
            .artboard(&project(), &ArtboardId(atom::ARTBOARD_PROFILE.into()))
            .expect("artboard")
            .revision
    }

    fn generation(env: &Env) -> u64 {
        env.runtime.project(&project()).expect("project").generation
    }

    fn name_of(env: &Env, node: &str) -> String {
        env.runtime
            .nodes(&project(), &ArtboardId(atom::ARTBOARD_PROFILE.into()))
            .expect("nodes")
            .into_iter()
            .find(|candidate| candidate.id.as_str() == node)
            .expect("node")
            .name
    }

    fn rename(env: &Env, session: &mut AgentSession, op: &str, node: &str, name: &str) {
        call(
            env,
            session,
            "write",
            json!({
                "projectId": atom::PROJECT,
                "operationId": op,
                "expect": {
                    "generation": generation(env),
                    "artboards": { (atom::ARTBOARD_PROFILE): revision(env) },
                },
                "ops": [{ "op": "patchNode", "nodeId": node, "name": name }],
                "label": format!("Renaming to {name}"),
            }),
        );
    }

    fn person_renames(env: &Env, op: &str, node: &str, name: &str) {
        let person = Actor {
            id: ActorId("act_personmaya".into()),
            kind: ActorKind::Person,
            display_name: "Maya".into(),
            color: "#2563EB".into(),
            agent: None,
        };
        let request: WriteRequest = serde_json::from_value(json!({
            "projectId": atom::PROJECT,
            "operationId": op,
            "expect": {
                "generation": generation(env),
                "artboards": { (atom::ARTBOARD_PROFILE): revision(env) },
            },
            "ops": [{ "op": "patchNode", "nodeId": node, "name": name }],
            "label": "Renaming",
        }))
        .expect("request");
        env.runtime
            .write_as(&request, &person, Role::Maintainer)
            .expect("the person's write commits");
    }

    #[test]
    fn an_agent_undoes_and_redoes_its_own_write() {
        let env = env();
        let mut agent = session();
        declare(&env, &mut agent);
        let before = name_of(&env, atom::PROFILE_NAME);
        rename(
            &env,
            &mut agent,
            "op_w206_rename1",
            atom::PROFILE_NAME,
            "Agent name",
        );

        let listed = call(
            &env,
            &mut agent,
            "history",
            json!({ "projectId": atom::PROJECT, "action": "list" }),
        );
        assert_eq!(listed["nextUndo"]["operationId"], "op_w206_rename1");
        assert_eq!(listed["nextUndo"]["undoable"], true);

        let undone = call(
            &env,
            &mut agent,
            "history",
            json!({ "projectId": atom::PROJECT, "action": "undo", "operationId": "op_w206_undo1" }),
        );
        assert_eq!(name_of(&env, atom::PROFILE_NAME), before);
        assert!(undone["nextUndo"].is_null(), "nothing left to undo");
        assert_eq!(undone["nextRedo"]["operationId"], "op_w206_undo1");

        call(
            &env,
            &mut agent,
            "history",
            json!({ "projectId": atom::PROJECT, "action": "redo", "operationId": "op_w206_redo1" }),
        );
        assert_eq!(name_of(&env, atom::PROFILE_NAME), "Agent name");
    }

    #[test]
    fn an_agents_undo_keeps_a_persons_later_change() {
        let env = env();
        let mut agent = session();
        declare(&env, &mut agent);
        rename(
            &env,
            &mut agent,
            "op_w206_rename2",
            atom::PROFILE_NAME,
            "Agent name",
        );
        person_renames(&env, "op_w206_person2", atom::PROFILE_NAME, "Person's name");

        let error = call_err(
            &env,
            &mut agent,
            "history",
            json!({ "projectId": atom::PROJECT, "action": "undo", "operationId": "op_w206_undo2" }),
        );
        assert_eq!(error.code, ErrorCode::Conflict);
        assert!(error.message.contains("Maya"), "{}", error.message);
        assert_eq!(name_of(&env, atom::PROFILE_NAME), "Person's name");
    }

    #[test]
    fn one_session_cannot_undo_another_sessions_write() {
        let env = env();
        let mut first = session();
        let mut second = session();
        declare(&env, &mut first);
        declare(&env, &mut second);
        rename(
            &env,
            &mut first,
            "op_w206_rename3",
            atom::PROFILE_NAME,
            "First's name",
        );

        let error = call_err(
            &env,
            &mut second,
            "history",
            json!({ "projectId": atom::PROJECT, "action": "undo", "operationId": "op_w206_undo3" }),
        );
        assert_eq!(error.code, ErrorCode::NotFound);
        assert_eq!(name_of(&env, atom::PROFILE_NAME), "First's name");
    }
}
