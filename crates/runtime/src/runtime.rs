//! The runtime: open projects, the MCP backend over them, and the sync
//! hub's snapshots.

use crate::checks::{Checks, SharedChecker, follow_up};
use crate::doc::{Actors, StoreDoc, lock};
use crate::export::{asset_base_url, checkpoint_snapshot, current_snapshot};
use crate::history::{StoreAssets, changes_between, checkpoint_id_for, load};
use crate::project::{OpenProject, not_open};
use crate::seed;
use crate::tsx::{RuntimeTsx, print_markup};
use delight_engine::{Engine, ProjectWriter, QueueLimits, Role, WriteContext, now_rfc3339};
use delight_history::RestoreRequest;
use delight_mcp::{
    AssetUpload, Availability, Backend, BackendResult, CheckpointRequest, LintRun, LintScope,
    RecoverRequest,
};
use delight_protocol::mcp::{
    ExportFile, ExportInput, ExportKind, ExportManifest, ExportOutput, ProjectSummary,
    SharedSelection,
};
use delight_protocol::sync::{
    Activity, ArtboardSnapshot, Change, CursorTarget, IssuesSnapshot, LibrarySnapshot, Snapshot,
    Subscription,
};
use delight_protocol::{
    Actor, ActorId, ActorKind, AgentSessionId, Artboard, ArtboardId, Asset, AssetId, AssetKind,
    AssetLicense, CheckNotRun, CheckStatus, CheckSummary, Checkpoint, CheckpointId, Comparison,
    ComponentId, DesignLink, ErrorCode, Expectations, Generation, HistoryEntry, Issue, Library,
    Node, NodeId, Op, OperationId, Page, PageId, Policy, Project, ProjectId, ProtocolError,
    RenameProject, RestorePlan, VersionRef, WriteRequest, WriteResult,
};
use delight_store::{OpenOptions, Store};
use delight_sync::{
    AgentPresence, Clock, Commit as SyncCommit, CommitChange, Hub, HubConfig, SnapshotSource,
    SourceSnapshot, SystemClock,
};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The file extension of a project.
pub const EXTENSION: &str = "delight";

/// How the runtime runs.
#[derive(Clone, Debug)]
pub struct RuntimeConfig {
    /// The folder holding the `.delight` files.
    pub projects_dir: PathBuf,
    pub open: OpenOptions,
    /// Per-project write queue limits.
    pub queue: QueueLimits,
    pub hub: HubConfig,
    /// The most projects open at once, or `None` for no limit. When a new
    /// project would pass it, the least recently used project nobody is
    /// using closes first; if every open project is in use, opening another
    /// is refused. The server sets it so the shared cache budget holds.
    pub max_open: Option<usize>,
}

impl RuntimeConfig {
    pub fn new(projects_dir: impl Into<PathBuf>) -> Self {
        Self {
            projects_dir: projects_dir.into(),
            open: OpenOptions::default(),
            queue: QueueLimits::default(),
            hub: HubConfig::default(),
            max_open: None,
        }
    }
}

struct Shared {
    config: RuntimeConfig,
    engine: Engine,
    actors: Actors,
    open: Mutex<BTreeMap<ProjectId, Arc<OpenProject>>>,
    closed: Mutex<BTreeSet<ProjectId>>,
    agents: Mutex<BTreeMap<ProjectId, Vec<Actor>>>,
    /// When each open project was last used, for idle eviction.
    used: Mutex<BTreeMap<ProjectId, Instant>>,
    checks: std::sync::OnceLock<Arc<dyn Checks>>,
    /// Held while an agent's name and color are picked and registered, so
    /// two sessions declaring at once can't take the same name.
    claims: Mutex<()>,
    /// Held while projects close to make room and while a project opens, so
    /// a project taken out of `open` still counts against `max_open` until
    /// its writer and store are gone, and two cache allowances never overlap.
    /// Taken before `open`, never while holding it.
    turnover: Mutex<()>,
}

/// Delight's runtime. Cheap to clone; clones share everything.
#[derive(Clone)]
pub struct Runtime {
    shared: Arc<Shared>,
    hub: Hub,
}

impl std::fmt::Debug for Runtime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Runtime")
            .field("projects_dir", &self.shared.config.projects_dir)
            .finish_non_exhaustive()
    }
}

/// The hub's snapshot reads.
struct Source(Arc<Shared>);

impl SnapshotSource for Source {
    fn snapshot(&self, subscription: &Subscription) -> Result<SourceSnapshot, ProtocolError> {
        snapshot(&self.0, subscription)
    }
}

/// The system actor the runtime writes seeds and repairs as.
pub fn system_actor() -> Actor {
    Actor {
        id: ActorId("act_delightsystem".into()),
        kind: ActorKind::System,
        display_name: "Delight".into(),
        color: "#6B7280".into(),
        agent: None,
    }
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

fn not_found(kind: &str, id: &str) -> ProtocolError {
    ProtocolError::new(ErrorCode::NotFound, format!("There is no {kind} `{id}`."))
}

fn invalid(message: impl Into<String>) -> ProtocolError {
    ProtocolError::new(ErrorCode::InvalidRequest, message)
}

/// The write-queue lane of an actor: its agent session, else its ID.
fn lane(actor: &Actor) -> String {
    match &actor.agent {
        Some(agent) => agent.session_id.0.clone(),
        None => actor.id.0.clone(),
    }
}

fn summary(project: Project, file_name: &str) -> ProjectSummary {
    let link = format!("/p/{}", project.id);
    ProjectSummary {
        project,
        file_name: file_name.to_owned(),
        link,
        missing: false,
    }
}

/// A file name from a project name: lower-case words joined by `-`.
fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_owned();
    if out.is_empty() {
        "project".into()
    } else {
        out.chars().take(60).collect()
    }
}

fn unique_file(dir: &Path, name: &str) -> String {
    let base = slug(name);
    let mut candidate = format!("{base}.{EXTENSION}");
    let mut n = 2;
    while dir.join(&candidate).exists() {
        candidate = format!("{base}-{n}.{EXTENSION}");
        n += 1;
    }
    candidate
}

fn valid_file_name(file_name: &str) -> Result<(), ProtocolError> {
    let ok = !file_name.is_empty()
        && !file_name.contains(['/', '\\'])
        && !file_name.starts_with('.')
        && file_name.ends_with(&format!(".{EXTENSION}"));
    if ok {
        Ok(())
    } else {
        Err(invalid(format!(
            "`{file_name}` is not a project file name; use a name like `atom.{EXTENSION}` from \
             the project list."
        )))
    }
}

impl Runtime {
    /// A runtime over the `.delight` files in `config.projects_dir`.
    pub fn new(config: RuntimeConfig) -> std::io::Result<Self> {
        Self::with_clock(config, Arc::new(SystemClock))
    }

    /// The same with the hub on another clock, for tests.
    pub fn with_clock(config: RuntimeConfig, clock: Arc<dyn Clock>) -> std::io::Result<Self> {
        std::fs::create_dir_all(&config.projects_dir)?;
        let hub_config = config.hub.clone();
        let shared = Arc::new(Shared {
            config,
            engine: Engine::new().with_tsx(RuntimeTsx),
            actors: Actors::default(),
            open: Mutex::new(BTreeMap::new()),
            closed: Mutex::new(BTreeSet::new()),
            agents: Mutex::new(BTreeMap::new()),
            used: Mutex::new(BTreeMap::new()),
            checks: std::sync::OnceLock::new(),
            claims: Mutex::new(()),
            turnover: Mutex::new(()),
        });
        let hub = Hub::with_config(Arc::new(Source(shared.clone())), hub_config, clock);
        Ok(Self { shared, hub })
    }

    /// Attaches the design checks. Call before any project opens; returns
    /// false if checks were already attached.
    pub fn attach_checks(&self, checks: Arc<dyn Checks>) -> bool {
        self.shared.checks.set(checks).is_ok()
    }

    pub fn hub(&self) -> &Hub {
        &self.hub
    }

    pub fn projects_dir(&self) -> &Path {
        &self.shared.config.projects_dir
    }

    /// Projects open now.
    pub fn open_projects(&self) -> Vec<ProjectId> {
        lock(&self.shared.open).keys().cloned().collect()
    }

    /// Writes waiting across every open project.
    pub fn queued_writes(&self) -> usize {
        lock(&self.shared.open)
            .values()
            .map(|project| project.queued())
            .sum()
    }

    /// Closes projects nobody has used for `idle`, then the least recently
    /// used ones while more than `max_open` are open. A project stays open
    /// while anyone is present (an editor or an agent cursor), while writes
    /// are queued, and while any caller still holds its handle: a call that
    /// took the handle holds it until its write has run and committed, so an
    /// eviction never lands between taking the handle and submitting, and
    /// never closes a project whose writer is busy (which would let a reopen
    /// read the file before that write commits).
    /// Unlike the `close` action, an evicted project reopens on its next use.
    /// Returns the projects it closed.
    pub fn evict_idle(&self, idle: Duration, max_open: usize) -> Vec<ProjectId> {
        self.evict(idle, max_open.max(1))
    }

    /// [`Self::evict_idle`] that may close every project nobody is using
    /// (`keep` of 0), for making room before another project opens.
    fn evict(&self, idle: Duration, keep: usize) -> Vec<ProjectId> {
        // Ask the hub who is present before taking the runtime's locks, so
        // the two never wait on each other.
        let present: BTreeSet<ProjectId> = self
            .open_projects()
            .into_iter()
            .filter(|id| !self.hub.presence(id).is_empty())
            .collect();
        let now = Instant::now();
        let mut evicted = Vec::new();
        // No project opens until the evicted ones have closed.
        let _turnover = lock(&self.shared.turnover);
        {
            let mut open = lock(&self.shared.open);
            let mut used = lock(&self.shared.used);
            used.retain(|id, _| open.contains_key(id));
            let mut candidates: Vec<(Instant, ProjectId)> = open
                .iter()
                .filter(|(id, project)| {
                    // Only the map holds it: no call is using this project.
                    Arc::strong_count(project) == 1
                        && project.queued() == 0
                        && !present.contains(*id)
                })
                .map(|(id, _)| (used.get(id).copied().unwrap_or(now), id.clone()))
                .collect();
            candidates.sort();
            let mut count = open.len();
            for (last, id) in candidates {
                let stale = now.saturating_duration_since(last) >= idle;
                if !stale && count <= keep {
                    continue;
                }
                if let Some(project) = open.remove(&id) {
                    used.remove(&id);
                    count -= 1;
                    evicted.push(project);
                }
            }
        }
        let ids = evicted.iter().map(|project| project.id.clone()).collect();
        for project in evicted {
            tracing::info!(project = %project.id, file = %project.file_name, "closed an idle project");
            project.close();
        }
        ids
    }

    /// Finishes queued writes and closes every project.
    pub fn shutdown(&self) {
        let projects: Vec<_> = std::mem::take(&mut *lock(&self.shared.open))
            .into_values()
            .collect();
        for project in projects {
            project.close();
        }
    }

    /// An agent's MCP session ended: its cursors leave every project.
    pub fn agent_session_closed(&self, session: &AgentSessionId) {
        let mut gone = Vec::new();
        for list in lock(&self.shared.agents).values_mut() {
            list.retain(|actor| {
                let ended = actor
                    .agent
                    .as_ref()
                    .is_some_and(|agent| &agent.session_id == session);
                if ended {
                    gone.push(actor.id.clone());
                }
                !ended
            });
        }
        gone.sort();
        gone.dedup();
        for actor in gone {
            self.hub.agent_disconnected(&actor);
        }
    }

    /// Commits a write as `actor` with `role`: queued fairly behind the
    /// project's other writes, committed durably, then published to the hub
    /// (the agent's presence first, then the patch with the same cursor).
    pub fn write_as(
        &self,
        request: &WriteRequest,
        actor: &Actor,
        role: Role,
    ) -> Result<WriteResult, ProtocolError> {
        self.write_with(request, actor, role, None)
    }

    fn write_with(
        &self,
        request: &WriteRequest,
        actor: &Actor,
        role: Role,
        content: Option<Vec<u8>>,
    ) -> Result<WriteResult, ProtocolError> {
        let project = self.handle(&request.project_id)?;
        self.shared.actors.remember(actor);
        let ctx = WriteContext::new(actor.clone(), role);
        let request = request.clone();
        let hub = self.hub.clone();
        let actor = actor.clone();
        let checks = self.shared.checks.get().cloned();
        let handle = project.clone();
        project.submit(&lane(&actor), move |writer| {
            if let Some(bytes) = content {
                writer.with_store_mut(|doc| doc.stage_content(bytes));
            }
            let outcome = writer.write(&ctx, &request);
            writer.with_store_mut(StoreDoc::clear_staged);
            let outcome = outcome?;
            if let Some(commit) = &outcome.commit {
                let published = writer.read(|doc| to_sync(doc, commit, &actor));
                hub.publish(published);
                if let Some(checks) = &checks {
                    let follow = writer.read(|doc| checks.after_commit(doc, commit));
                    follow_up(&handle, writer, &hub, checks, follow);
                }
            }
            Ok(outcome.result)
        })
    }

    fn handle(&self, id: &ProjectId) -> Result<Arc<OpenProject>, ProtocolError> {
        self.make_room(|open| !open.contains_key(id));
        self.shared.handle(id, WhenFull::Refuse)
    }

    fn scan(&self) -> Vec<(String, Project)> {
        self.shared.scan()
    }

    fn open_file(&self, file_name: &str) -> Result<Arc<OpenProject>, ProtocolError> {
        self.make_room(|open| !open.values().any(|p| p.file_name == file_name));
        self.shared.open_file(file_name)
    }

    /// When a project is about to open and `max_open` projects already are,
    /// closes the least recently used one nobody is using, so the cap (and
    /// with it the cache budget) holds without waiting for upkeep.
    fn make_room(&self, opening: impl FnOnce(&BTreeMap<ProjectId, Arc<OpenProject>>) -> bool) {
        let Some(max) = self.shared.config.max_open else {
            return;
        };
        let max = max.max(1);
        let full = {
            let open = lock(&self.shared.open);
            opening(&open) && open.len() >= max
        };
        if full {
            self.evict(Duration::MAX, max - 1);
        }
    }

    fn summary_of(&self, project: &OpenProject) -> ProjectSummary {
        summary(
            project.read(delight_engine::DocumentRead::project),
            &project.file_name,
        )
    }

    fn store_read<T>(
        &self,
        id: &ProjectId,
        f: impl FnOnce(&Store) -> delight_store::Result<T>,
    ) -> BackendResult<T> {
        let project = self.handle(id)?;
        project.read(|doc| doc.store(|store| f(store).map_err(ProtocolError::from)))
    }

    /// Actors working on a project now: its agents and the people present.
    fn active_editors(&self, id: &ProjectId) -> Vec<Actor> {
        let mut actors: BTreeMap<ActorId, Actor> = lock(&self.shared.agents)
            .get(id)
            .into_iter()
            .flatten()
            .map(|actor| (actor.id.clone(), actor.clone()))
            .collect();
        for state in self.hub.presence(id) {
            actors.insert(state.actor.id.clone(), state.actor);
        }
        actors.into_values().collect()
    }

    /// Runs `f` on the project's write thread with the store.
    fn on_store<T: Send + 'static>(
        &self,
        id: &ProjectId,
        actor: &Actor,
        f: impl FnOnce(&mut StoreDoc) -> Result<T, ProtocolError> + Send + 'static,
    ) -> Result<T, ProtocolError> {
        let project = self.handle(id)?;
        self.shared.actors.remember(actor);
        project.submit(&lane(actor), move |writer| writer.with_store_mut(f))
    }

    /// An asset's record and bytes, from the current library or, with
    /// `checkpoint`, from the library that checkpoint saved.
    pub fn asset_content(
        &self,
        project: &ProjectId,
        checkpoint: Option<&CheckpointId>,
        asset: &AssetId,
    ) -> Result<(Asset, Vec<u8>), ProtocolError> {
        let handle = self.handle(project)?;
        handle.read(|doc| -> Result<(Asset, Vec<u8>), ProtocolError> {
            let library = match checkpoint {
                Some(checkpoint) => {
                    doc.store(|store| store.load_checkpoint(checkpoint))?
                        .library
                }
                None => doc.library(),
            };
            let record = library
                .assets
                .into_iter()
                .find(|known| known.id == *asset)
                .ok_or_else(|| not_found("asset", asset.as_str()))?;
            let bytes = doc
                .store(|store| store.content(&record.sha256))?
                .ok_or_else(|| {
                    ProtocolError::new(
                        ErrorCode::NotFound,
                        format!("The bytes of asset `{asset}` are missing from the project file."),
                    )
                    .with_next_action("Upload the file again with `assets` action `upload`.")
                })?;
            Ok((record, bytes))
        })
    }

    /// Writes the project as a standalone `.delight` copy in the `exports`
    /// folder and describes it as an export file that downloads from the
    /// start page's export route.
    fn export_delight(&self, input: &ExportInput) -> BackendResult<ExportOutput> {
        if let Some(checkpoint) = &input.checkpoint_id {
            return Err(ProtocolError::new(
                ErrorCode::UnsupportedFormat,
                format!("Checkpoint `{checkpoint}` can't be exported as a `.delight` file yet."),
            )
            .with_next_action(
                "Export the current state with kind `delight`, or export the checkpoint as \
                 `react` or `designSystem`.",
            ));
        }
        let copy = self.export_project_copy(&input.project_id, None)?;
        let file = copy
            .file_name
            .rsplit('/')
            .next()
            .unwrap_or(&copy.file_name)
            .to_owned();
        let path = self.shared.config.projects_dir.join(&copy.file_name);
        let bytes = std::fs::read(&path).map_err(|error| {
            ProtocolError::new(
                ErrorCode::Io,
                format!("Could not read the exported copy: {error}"),
            )
        })?;
        Ok(ExportOutput {
            checkpoint_id: None,
            files: vec![ExportFile {
                path: format!("{}.{EXTENSION}", slug(&copy.project.name)),
                bytes: bytes.len() as u64,
                sha256: delight_store::sha256_hex(&bytes),
                url: Some(format!("/api/start/exports/{file}")),
                contents: None,
            }],
            manifest: ExportManifest::default(),
            open_issues: Vec::new(),
        })
    }
}

/// What opening a project does when `max_open` projects already are.
#[derive(Clone, Copy, PartialEq, Eq)]
enum WhenFull {
    /// Refuse: the caller already closed what it could (see
    /// `Runtime::make_room`), and everything left is in use.
    Refuse,
    /// Close the least recently used projects no call is using first (see
    /// `Shared::close_unused`), then refuse if that wasn't enough.
    CloseUnused,
}

impl Shared {
    /// An open project, opening its file if no one closed it.
    fn handle(
        &self,
        id: &ProjectId,
        when_full: WhenFull,
    ) -> Result<Arc<OpenProject>, ProtocolError> {
        {
            let open = lock(&self.open);
            if let Some(project) = open.get(id) {
                lock(&self.used).insert(id.clone(), Instant::now());
                return Ok(project.clone());
            }
        }
        if lock(&self.closed).contains(id) {
            return Err(not_open(id));
        }
        let file = self
            .scan()
            .into_iter()
            .find(|(_, project)| project.id == *id)
            .map(|(file, _)| file)
            .ok_or_else(|| not_found("project", id.as_str()))?;
        if when_full == WhenFull::CloseUnused {
            self.close_unused();
        }
        self.open_file(&file)
    }

    /// At `max_open`, closes the least recently used projects no call is using
    /// until one more fits. They are taken out of the map under the lock and
    /// closed after it, so each writer (and its page cache) is gone before
    /// the project that needed the room opens.
    fn close_unused(&self) {
        let Some(max) = self.config.max_open else {
            return;
        };
        let max = max.max(1);
        let mut retired = Vec::new();
        // No project opens until the retired ones have closed.
        let _turnover = lock(&self.turnover);
        {
            let mut open = lock(&self.open);
            let mut used = lock(&self.used);
            let now = Instant::now();
            let mut unused: Vec<(Instant, ProjectId)> = open
                .iter()
                .filter(|(_, project)| Arc::strong_count(project) == 1 && project.queued() == 0)
                .map(|(id, _)| (used.get(id).copied().unwrap_or(now), id.clone()))
                .collect();
            unused.sort();
            for (_, id) in unused {
                if open.len() < max {
                    break;
                }
                if let Some(project) = open.remove(&id) {
                    used.remove(&id);
                    retired.push(project);
                }
            }
        }
        for project in retired {
            tracing::info!(project = %project.id, "closed an unused project to make room");
            project.close();
        }
    }

    /// Every `.delight` file in the folder, with its project record.
    fn scan(&self) -> Vec<(String, Project)> {
        let dir = &self.config.projects_dir;
        let Ok(entries) = std::fs::read_dir(dir) else {
            return Vec::new();
        };
        let open: BTreeMap<String, Arc<OpenProject>> = lock(&self.open)
            .values()
            .map(|project| (project.file_name.clone(), project.clone()))
            .collect();
        let mut found = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some(EXTENSION) {
                continue;
            }
            let Some(file) = path.file_name().and_then(|f| f.to_str()).map(str::to_owned) else {
                continue;
            };
            if let Some(project) = open.get(&file) {
                found.push((file, project.read(delight_engine::DocumentRead::project)));
                continue;
            }
            let options = OpenOptions {
                check_integrity: false,
                ..self.config.open.clone()
            };
            match Store::open(&path, &options).and_then(|store| store.project()) {
                Ok(project) => found.push((file, project)),
                Err(error) => tracing::warn!(%error, file = %file, "skipping a project file"),
            }
        }
        found.sort_by(|a, b| a.0.cmp(&b.0));
        found
    }

    fn open_file(&self, file_name: &str) -> Result<Arc<OpenProject>, ProtocolError> {
        valid_file_name(file_name)?;
        // Waits for any project closing to make room to finish closing.
        let _turnover = lock(&self.turnover);
        let mut open = lock(&self.open);
        if let Some(project) = open.values().find(|p| p.file_name == file_name) {
            return Ok(project.clone());
        }
        if let Some(max) = self.config.max_open
            && open.len() >= max.max(1)
        {
            return Err(ProtocolError::new(
                ErrorCode::QueueFull,
                format!(
                    "{} projects are open and in use, which is as many as this server keeps open at once.",
                    open.len()
                ),
            )
            .with_next_action(
                "Close a project nobody is using, or try again once one goes idle.",
            ));
        }
        let path = self.config.projects_dir.join(file_name);
        if !path.exists() {
            return Err(not_found("project file", file_name)
                .with_next_action("List projects with `project` action `list`."));
        }
        let store = Store::open(&path, &self.config.open)?;
        let doc = StoreDoc::new(store, self.actors.clone())?;
        let id = delight_engine::DocumentRead::project(&doc).id;
        if let Some(other) = open.get(&id) {
            return Err(ProtocolError::new(
                ErrorCode::Conflict,
                format!(
                    "`{file_name}` holds project `{id}`, which is already open from `{}`.",
                    other.file_name
                ),
            ));
        }
        let engine = match self.checks.get() {
            Some(checks) => self
                .engine
                .clone()
                .with_checker(SharedChecker(checks.checker())),
            None => self.engine.clone(),
        };
        let writer = ProjectWriter::new(doc, engine);
        let project = OpenProject::start(
            id.clone(),
            file_name.to_owned(),
            path,
            writer,
            self.config.queue,
        );
        open.insert(id.clone(), project.clone());
        lock(&self.used).insert(id.clone(), Instant::now());
        drop(open);
        lock(&self.closed).remove(&id);
        tracing::info!(project = %id, file = %file_name, "opened project");
        Ok(project)
    }
}

/// The hub's commit for an engine commit.
fn to_sync(doc: &StoreDoc, commit: &delight_engine::Commit, actor: &Actor) -> SyncCommit {
    let project = &commit.project;
    let mut out = SyncCommit::new(
        project.id.clone(),
        project.generation,
        project.document_revision,
        project.library_revision,
    )
    .with_actor(actor.clone())
    .with_operation(commit.operation_id.clone());
    out.artboards = commit.receipt.result.artboards.clone();
    if let Some(label) = &commit.label {
        out = out.with_label(label.clone());
    }
    if let Some(CursorTarget::Node(node)) = &commit.cursor {
        out = out.with_focus(node.artboard_id.clone(), node.node_id.clone());
        if let Some(artboard) = delight_engine::DocumentRead::artboard(doc, &node.artboard_id) {
            out = out.with_page(artboard.page_id);
        }
    }
    for change in &commit.changes {
        let entry = match change {
            Change::NodeRemoved(removed) => match doc.removed_node_artboard(&removed.id) {
                Some(artboard) => CommitChange::in_artboard(change.clone(), artboard),
                None => CommitChange::new(change.clone()),
            },
            _ => CommitChange::new(change.clone()),
        };
        out.changes.push(entry);
    }
    out
}

fn snapshot(
    shared: &Arc<Shared>,
    subscription: &Subscription,
) -> Result<SourceSnapshot, ProtocolError> {
    let project_id = match subscription {
        Subscription::Outline(scope)
        | Subscription::Library(scope)
        | Subscription::Presence(scope) => &scope.project_id,
        Subscription::Artboard(scope) => &scope.project_id,
        Subscription::Issues(scope) => &scope.project_id,
    };
    // The hub asks for this while it holds its own locks, so it can't ask
    // who is present; at the cap it closes a project no call is using.
    let project = shared.handle(project_id, WhenFull::CloseUnused)?;
    project.read(|doc| {
        let record = delight_engine::DocumentRead::project(doc);
        let generation = record.generation;
        doc.store(|store| -> Result<SourceSnapshot, ProtocolError> {
            Ok(match subscription {
                Subscription::Outline(_) => SourceSnapshot {
                    generation,
                    revision: record.document_revision,
                    snapshot: Snapshot::Outline(store.project_map()?),
                },
                Subscription::Library(_) => SourceSnapshot {
                    generation,
                    revision: record.library_revision,
                    snapshot: Snapshot::Library(LibrarySnapshot {
                        library: store.library()?,
                        policy: store.policy()?,
                        exceptions: store.exceptions()?,
                    }),
                },
                Subscription::Artboard(scope) => {
                    let artboard = store
                        .artboard(&scope.artboard_id)?
                        .ok_or_else(|| not_found("artboard", scope.artboard_id.as_str()))?;
                    let nodes = store.artboard_nodes(&scope.artboard_id)?;
                    SourceSnapshot {
                        generation,
                        revision: artboard.revision,
                        snapshot: Snapshot::Artboard(ArtboardSnapshot { artboard, nodes }),
                    }
                }
                Subscription::Issues(scope) => {
                    let revision = match &scope.artboard_id {
                        Some(id) => {
                            store
                                .artboard(id)?
                                .ok_or_else(|| not_found("artboard", id.as_str()))?
                                .revision
                        }
                        None => record.document_revision,
                    };
                    SourceSnapshot {
                        generation,
                        revision,
                        snapshot: Snapshot::Issues(IssuesSnapshot {
                            issues: store.issues(scope.artboard_id.as_ref())?,
                        }),
                    }
                }
                Subscription::Presence(_) => {
                    return Err(invalid("Presence comes from the hub, not the store."));
                }
            })
        })
    })
}

impl Backend for Runtime {
    fn list_projects(&self) -> BackendResult<Vec<ProjectSummary>> {
        Ok(self
            .scan()
            .into_iter()
            .map(|(file, project)| summary(project, &file))
            .collect())
    }

    fn open_project(&self, file_name: &str) -> BackendResult<ProjectSummary> {
        let project = self.open_file(file_name)?;
        Ok(self.summary_of(&project))
    }

    fn create_project(
        &self,
        name: &str,
        starter: bool,
        actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 120 {
            return Err(invalid("A project name is 1 to 120 characters."));
        }
        let file_name = {
            let _guard = lock(&self.shared.open);
            unique_file(&self.shared.config.projects_dir, name)
        };
        let path = self.shared.config.projects_dir.join(&file_name);
        let author = actor.cloned().unwrap_or_else(system_actor);
        seed::create_blank(&path, name, starter, &author, &self.shared.config.open)?;
        let project = self.open_file(&file_name)?;
        Ok(self.summary_of(&project))
    }

    fn rename_project(
        &self,
        project: &ProjectId,
        name: &str,
        actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        let handle = self.handle(project)?;
        // A rename changes the document, so it names the revision it read.
        let (generation, document) = handle.read(|doc| {
            let project = delight_engine::DocumentRead::project(doc);
            (project.generation, project.document_revision)
        });
        let request = WriteRequest {
            project_id: project.clone(),
            operation_id: OperationId::generate(),
            expect: Expectations {
                generation,
                artboards: BTreeMap::new(),
                library: None,
                document: Some(document),
            },
            ops: vec![Op::RenameProject(RenameProject {
                name: name.to_owned(),
            })],
            dry_run: false,
            label: Some("Renaming the project".into()),
        };
        let (actor, role) = match actor {
            Some(actor) => (actor.clone(), Role::Editor),
            None => (system_actor(), Role::Maintainer),
        };
        self.write_as(&request, &actor, role)?;
        Ok(self.summary_of(&handle))
    }

    fn duplicate_project(
        &self,
        _project: &ProjectId,
        _name: Option<&str>,
        _actor: Option<&Actor>,
    ) -> BackendResult<ProjectSummary> {
        Err(invalid("Duplicating a whole project is not available in this runtime yet.")
            .with_next_action("Export a copy with `project` action `exportCopy`, or duplicate pages and artboards with `write`."))
    }

    fn export_project_copy(
        &self,
        project: &ProjectId,
        name: Option<&str>,
    ) -> BackendResult<ProjectSummary> {
        let handle = self.handle(project)?;
        let record = handle.read(delight_engine::DocumentRead::project);
        let exports = self.shared.config.projects_dir.join("exports");
        std::fs::create_dir_all(&exports).map_err(|error| {
            ProtocolError::new(
                ErrorCode::Io,
                format!("Could not make the exports folder: {error}"),
            )
        })?;
        let name = name.map_or_else(|| format!("{} export", record.name), str::to_owned);
        let file = unique_file(&exports, &name);
        let dest = exports.join(&file);
        handle.read(|doc| doc.store(|store| store.export_copy(&dest).map(|_| ())))?;
        let mut out = summary(record, &format!("exports/{file}"));
        out.link = format!("/files/exports/{file}");
        Ok(out)
    }

    fn close_project(&self, project: &ProjectId) -> BackendResult<ProjectSummary> {
        let handle = self.handle(project)?;
        let out = self.summary_of(&handle);
        // No project opens in its place until its writer has stopped.
        let _turnover = lock(&self.shared.turnover);
        lock(&self.shared.open).remove(project);
        lock(&self.shared.closed).insert(project.clone());
        handle.close();
        Ok(out)
    }

    fn project(&self, project: &ProjectId) -> BackendResult<Project> {
        let handle = self.handle(project)?;
        Ok(handle.read(delight_engine::DocumentRead::project))
    }

    fn pages(&self, project: &ProjectId) -> BackendResult<Vec<Page>> {
        let mut pages = self.store_read(project, |store| store.pages())?;
        pages.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        Ok(pages)
    }

    fn artboards(
        &self,
        project: &ProjectId,
        page: Option<&PageId>,
    ) -> BackendResult<Vec<Artboard>> {
        let pages = match page {
            Some(page) => vec![page.clone()],
            None => self
                .pages(project)?
                .into_iter()
                .map(|page| page.id)
                .collect(),
        };
        self.store_read(project, |store| {
            let mut all = Vec::new();
            for page in &pages {
                let mut artboards = store.artboards(page)?;
                artboards.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
                all.extend(artboards);
            }
            Ok(all)
        })
    }

    fn nodes(&self, project: &ProjectId, artboard: &ArtboardId) -> BackendResult<Vec<Node>> {
        self.store_read(project, |store| store.artboard_nodes(artboard))
    }

    fn library(&self, project: &ProjectId) -> BackendResult<Library> {
        let handle = self.handle(project)?;
        Ok(handle.read(StoreDoc::library))
    }

    fn policy(&self, project: &ProjectId) -> BackendResult<Policy> {
        let handle = self.handle(project)?;
        Ok(handle.read(delight_engine::DocumentRead::policy))
    }

    fn lint(&self, project: &ProjectId, scope: &LintScope) -> BackendResult<Availability<LintRun>> {
        let Some(checks) = self.shared.checks.get().cloned() else {
            return Ok(Availability::unavailable(
                "lint_runner_missing: no lint runner is attached to this runtime",
            ));
        };
        let handle = self.handle(project)?;
        let hub = self.hub.clone();
        let scope = scope.clone();
        let target = handle.clone();
        handle.submit("checks", move |writer| {
            let (run, follow) = writer.read(|doc| checks.run(doc, &scope))?;
            follow_up(&target, writer, &hub, &checks, follow);
            Ok(run)
        })
    }

    fn issues(&self, project: &ProjectId) -> BackendResult<Vec<Issue>> {
        self.store_read(project, |store| store.issues(None))
    }

    fn selections(&self, project: &ProjectId) -> BackendResult<Vec<SharedSelection>> {
        self.handle(project)?;
        Ok(self
            .hub
            .presence(project)
            .into_iter()
            .filter(|state| state.actor.kind == ActorKind::Person && !state.selection.is_empty())
            .map(|state| {
                let link = DesignLink {
                    project_id: project.clone(),
                    page_id: state.page_id.clone(),
                    artboard_id: state.artboard_id.clone(),
                    node_ids: state.selection.clone(),
                    checkpoint_id: None,
                }
                .to_path();
                SharedSelection {
                    actor: state.actor,
                    page_id: state.page_id,
                    artboard_id: state.artboard_id,
                    node_ids: state.selection,
                    link,
                }
            })
            .collect())
    }

    fn history(&self, project: &ProjectId) -> BackendResult<Vec<HistoryEntry>> {
        self.store_read(project, |store| store.history(0, 10_000))
    }

    fn checkpoints(&self, project: &ProjectId) -> BackendResult<Vec<Checkpoint>> {
        self.store_read(project, |store| store.checkpoints())
    }

    fn artboard(&self, project: &ProjectId, artboard: &ArtboardId) -> BackendResult<Artboard> {
        self.store_read(project, |store| store.artboard(artboard))?
            .ok_or_else(|| not_found("artboard", artboard.as_str()))
    }

    fn locate_node(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Option<ArtboardId>> {
        Ok(self
            .store_read(project, |store| store.node(node))?
            .map(|node| node.artboard_id))
    }

    fn node(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Option<Node>> {
        self.store_read(project, |store| store.node(node))
    }

    fn node_subtree(&self, project: &ProjectId, node: &NodeId) -> BackendResult<Vec<Node>> {
        self.store_read(project, |store| {
            let Some(root) = store.node(node)? else {
                return Ok(Vec::new());
            };
            let subtree = store.subtree(
                &root.artboard_id,
                Some(node),
                delight_store::MAX_SUBTREE_DEPTH,
            )?;
            if !subtree.truncated {
                return Ok(subtree.nodes.into_iter().map(|read| read.node).collect());
            }
            // Deeper than one subtree read goes: walk the whole artboard.
            let nodes = store.artboard_nodes(&root.artboard_id)?;
            Ok(subtree_of(nodes, node))
        })
    }

    fn instance_counts(&self, project: &ProjectId) -> BackendResult<BTreeMap<ComponentId, u64>> {
        self.store_read(project, |store| store.instance_counts())
    }

    fn agents(&self, project: &ProjectId) -> BackendResult<Vec<Actor>> {
        Ok(lock(&self.shared.agents)
            .get(project)
            .cloned()
            .unwrap_or_default())
    }

    fn register_agent(&self, project: &ProjectId, actor: &Actor) -> BackendResult<()> {
        self.handle(project)?;
        self.shared.actors.remember(actor);
        {
            let mut agents = lock(&self.shared.agents);
            let list = agents.entry(project.clone()).or_default();
            match list.iter_mut().find(|known| known.id == actor.id) {
                Some(known) => *known = actor.clone(),
                None => list.push(actor.clone()),
            }
        }
        self.hub.set_agent_presence(
            project,
            actor,
            AgentPresence {
                page_id: None,
                artboard_id: None,
                cursor: None,
                activity: Activity::Reading,
                label: None,
            },
        );
        Ok(())
    }

    fn claim_agent(
        &self,
        project: &ProjectId,
        previous: Option<&Actor>,
        assign: &dyn Fn(&[Actor]) -> Actor,
    ) -> BackendResult<Actor> {
        // Most calls keep the session's actor; those need no claim.
        let actor = assign(&self.agents(project)?);
        if previous == Some(&actor) {
            return Ok(actor);
        }
        let _claim = lock(&self.shared.claims);
        let actor = assign(&self.agents(project)?);
        if previous != Some(&actor) {
            self.register_agent(project, &actor)?;
        }
        Ok(actor)
    }

    fn write(&self, request: &WriteRequest, actor: &Actor) -> BackendResult<WriteResult> {
        self.write_as(request, actor, Role::Editor)
    }

    fn upload_asset(
        &self,
        upload: &AssetUpload<'_>,
        actor: &Actor,
    ) -> BackendResult<(Asset, WriteResult)> {
        let handle = self.handle(upload.project_id)?;
        let sha256 = delight_store::sha256_hex(upload.bytes);
        let existing = handle
            .read(StoreDoc::library)
            .assets
            .into_iter()
            .find(|asset| asset.sha256 == sha256);
        if let Some(asset) = existing {
            let project = handle.read(delight_engine::DocumentRead::project);
            let result = WriteResult {
                project_id: project.id.clone(),
                operation_id: upload.operation_id.clone(),
                actor_id: actor.id.clone(),
                generation: project.generation,
                document_revision: project.document_revision,
                library_revision: project.library_revision,
                artboards: BTreeMap::new(),
                created: Vec::new(),
                checks: checks(),
                replayed: false,
                link: format!("/p/{}", project.id),
                dry_run: None,
            };
            return Ok((asset, result));
        }
        let asset = Asset {
            id: AssetId::generate(),
            name: upload.name.to_owned(),
            kind: if upload.mime.starts_with("font/") {
                AssetKind::Font
            } else {
                AssetKind::Image
            },
            mime: upload.mime.to_owned(),
            sha256,
            bytes: upload.bytes.len() as u64,
            width: None,
            height: None,
            license: AssetLicense::Unknown,
            fallback_family: None,
        };
        let ops = vec![Op::AddAsset(delight_protocol::AddAsset {
            asset: asset.clone(),
        })];
        let request = WriteRequest {
            project_id: upload.project_id.clone(),
            operation_id: upload.operation_id.clone(),
            expect: upload.expect.clone(),
            ops,
            dry_run: false,
            label: Some(format!("Uploading {}", upload.name)),
        };
        let result = self.write_with(&request, actor, Role::Editor, Some(upload.bytes.to_vec()))?;
        Ok((asset, result))
    }

    fn asset_url(&self, project: &ProjectId, asset: &AssetId) -> String {
        crate::export::asset_url(project, asset)
    }

    fn undo(
        &self,
        _project: &ProjectId,
        _session: &AgentSessionId,
        _operation_id: &OperationId,
        _actor: &Actor,
    ) -> BackendResult<WriteResult> {
        Err(undo_unavailable())
    }

    fn redo(
        &self,
        _project: &ProjectId,
        _session: &AgentSessionId,
        _operation_id: &OperationId,
        _actor: &Actor,
    ) -> BackendResult<WriteResult> {
        Err(undo_unavailable())
    }

    fn create_checkpoint(
        &self,
        request: &CheckpointRequest<'_>,
        actor: &Actor,
    ) -> BackendResult<Checkpoint> {
        let name = request.name.trim().to_owned();
        if name.is_empty() || name.chars().count() > 80 {
            return Err(invalid("A checkpoint name is 1 to 80 characters."));
        }
        let note = request.note.to_owned();
        let id = request
            .operation_id
            .map_or_else(CheckpointId::generate, checkpoint_id_for);
        let author = actor.clone();
        self.on_store(request.project_id, actor, move |doc| {
            doc.store_mut(|store| -> Result<Checkpoint, ProtocolError> {
                if let Some(existing) = store.checkpoint(&id)? {
                    return Ok(existing);
                }
                Ok(store.create_checkpoint(&delight_store::NewCheckpoint {
                    id,
                    name,
                    note,
                    author,
                    created_at: now_rfc3339(),
                    automatic: false,
                })?)
            })
        })
    }

    fn compare(
        &self,
        project: &ProjectId,
        from: &VersionRef,
        to: &VersionRef,
    ) -> BackendResult<Comparison> {
        let ids: Vec<&CheckpointId> = [from, to]
            .into_iter()
            .filter_map(|version| match version {
                VersionRef::Checkpoint(checkpoint) => Some(&checkpoint.checkpoint_id),
                VersionRef::Current => None,
            })
            .collect();
        let handle = self.handle(project)?;
        handle.read(|doc| {
            doc.store(|store| -> Result<Comparison, ProtocolError> {
                let (history, current) = load(store, &ids)?;
                Ok(history.compare(from, to, &current)?)
            })
        })
    }

    fn plan_restore(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
    ) -> BackendResult<RestorePlan> {
        let editors = self.active_editors(project);
        let handle = self.handle(project)?;
        handle.read(|doc| {
            doc.store(|store| -> Result<RestorePlan, ProtocolError> {
                let (history, current) = load(store, &[checkpoint])?;
                Ok(history.plan_restore(checkpoint, &current, editors)?)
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
        let restored_from = checkpoint.clone();
        let checkpoint = checkpoint.clone();
        let author = actor.clone();
        let project_id = project.clone();
        let result = self.on_store(project, actor, move |doc| {
            let operation_id = OperationId::generate();
            let restored = doc.store(|store| {
                let (mut history, current) = load(store, &[&checkpoint])?;
                let restored = history.restore(
                    RestoreRequest {
                        checkpoint_id: checkpoint.clone(),
                        expected_generation,
                        operation_id: operation_id.clone(),
                        actor: author.clone(),
                        at: now_rfc3339(),
                    },
                    &current,
                    &StoreAssets(store),
                )?;
                let changes = changes_between(&current, &restored.state);
                Ok::<_, ProtocolError>((restored, changes))
            })?;
            let (restored, changes) = restored;
            let project = restored.state.project.clone();
            let result = WriteResult {
                project_id: project_id.clone(),
                operation_id: operation_id.clone(),
                actor_id: author.id.clone(),
                generation: project.generation,
                document_revision: project.document_revision,
                library_revision: project.library_revision,
                artboards: restored
                    .state
                    .artboards
                    .iter()
                    .map(|snapshot| (snapshot.artboard.id.clone(), snapshot.artboard.revision))
                    .collect(),
                created: Vec::new(),
                checks: checks(),
                replayed: false,
                link: format!("/p/{project_id}"),
                dry_run: None,
            };
            let saved = restored.saved.clone();
            let mut entry = restored.entry.clone();
            let committed = result.clone();
            doc.store_mut(move |store| -> Result<(), ProtocolError> {
                store.create_checkpoint(&delight_store::NewCheckpoint {
                    id: saved.id,
                    name: saved.name,
                    note: saved.note,
                    author: author.clone(),
                    created_at: saved.created_at,
                    automatic: true,
                })?;
                entry.sequence = store.next_history_sequence()?;
                store.commit(&delight_store::Commit {
                    receipt: delight_store::Receipt {
                        operation_id,
                        actor_id: author.id.clone(),
                        request_hash: format!("restore:{checkpoint}"),
                        committed_at: now_rfc3339(),
                        result: committed,
                    },
                    expected: None,
                    changes,
                    history: Some(entry),
                    actors: vec![author],
                    asset_content: Vec::new(),
                })?;
                Ok(())
            })?;
            Ok(result)
        })?;
        self.hub.generation_changed(
            project,
            result.generation,
            Some(restored_from),
            actor.id.clone(),
        );
        Ok(result)
    }

    fn recover(&self, request: &RecoverRequest<'_>, actor: &Actor) -> BackendResult<WriteResult> {
        let handle = self.handle(request.project_id)?;
        let recovery = handle.read(|doc| {
            doc.store(|store| {
                let (history, current) = load(store, &[request.checkpoint_id])?;
                Ok::<_, ProtocolError>(history.recover(
                    &delight_history::RecoverRequest {
                        checkpoint_id: request.checkpoint_id.clone(),
                        artboard_id: request.artboard_id.clone(),
                        page_id: request.page_id.clone(),
                        mode: request.mode,
                    },
                    &current,
                )?)
            })
        })?;
        let write = recovery.write_request(
            request.project_id.clone(),
            request.operation_id.clone(),
            Some("Recovering an earlier artboard".into()),
        );
        self.write_as(&write, actor, Role::Editor)
    }

    fn delete_checkpoint(
        &self,
        project: &ProjectId,
        checkpoint: &CheckpointId,
        actor: &Actor,
    ) -> BackendResult<u64> {
        let checkpoint = checkpoint.clone();
        self.on_store(project, actor, move |doc| {
            doc.store_mut(|store| -> Result<u64, ProtocolError> {
                Ok(store.delete_checkpoint(&checkpoint)?)
            })
        })
    }

    fn print_tsx(
        &self,
        project: &ProjectId,
        _artboard: &Artboard,
        nodes: &[Node],
        roots: &[NodeId],
    ) -> BackendResult<Availability<String>> {
        let library = self.library(project)?;
        Ok(Availability::Available(print_markup(
            &library, nodes, roots, 64,
        )?))
    }

    fn export(&self, input: &ExportInput) -> BackendResult<ExportOutput> {
        match input.kind {
            ExportKind::React | ExportKind::Tsx | ExportKind::DesignSystem => {
                let handle = self.handle(&input.project_id)?;
                let checkpoint = input.checkpoint_id.as_ref();
                let (snapshot, policy) = handle.read(|doc| {
                    doc.store(|store| match checkpoint {
                        Some(checkpoint) => checkpoint_snapshot(store, checkpoint),
                        None => current_snapshot(store),
                    })
                })?;
                let options = delight_export::ExportOptions {
                    existing: None,
                    asset_base_url: asset_base_url(&input.project_id, checkpoint),
                };
                let export = if input.kind == ExportKind::DesignSystem {
                    delight_export::design_system::export_design_system(
                        &snapshot,
                        input,
                        &options,
                        Some(&policy),
                    )?
                } else {
                    delight_export::export_snapshot(&snapshot, input, &options)?
                };
                Ok(export.output)
            }
            ExportKind::Delight => self.export_delight(input),
            ExportKind::Png => Err(ProtocolError::new(
                ErrorCode::UnsupportedFormat,
                "This runtime cannot produce PNG exports yet.",
            )
            .with_next_action(
                "Render the artboard with `inspect` to see it at each width and mode.",
            )),
        }
    }
}

fn undo_unavailable() -> ProtocolError {
    ProtocolError::new(
        ErrorCode::InvalidRequest,
        "Undo and redo per actor are not available in this runtime yet.",
    )
    .with_next_action("Make the reverse edit with `write`, or restore a checkpoint.")
}

/// `root` and every node under it, out of all the nodes of its artboard.
fn subtree_of(nodes: Vec<Node>, root: &NodeId) -> Vec<Node> {
    let mut below: BTreeMap<NodeId, Vec<Node>> = BTreeMap::new();
    let mut found = None;
    for node in nodes {
        if node.id == *root {
            found = Some(node);
        } else if let Some(parent) = node.parent_id.clone() {
            below.entry(parent).or_default().push(node);
        }
    }
    let mut out = Vec::new();
    let mut next: Vec<Node> = found.into_iter().collect();
    while let Some(node) = next.pop() {
        if let Some(children) = below.remove(&node.id) {
            next.extend(children);
        }
        out.push(node);
    }
    out
}

#[cfg(test)]
mod cap_tests {
    use super::*;

    fn runtime(dir: &Path, max_open: usize) -> Runtime {
        let mut config = RuntimeConfig::new(dir);
        config.max_open = Some(max_open);
        Runtime::new(config).unwrap()
    }

    #[test]
    fn opening_past_the_cap_closes_an_unused_project_first() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = runtime(dir.path(), 1);
        let a = runtime
            .create_project("Alpha", false, None)
            .unwrap()
            .project
            .id;
        let b = runtime
            .create_project("Beta", false, None)
            .unwrap()
            .project
            .id;
        // Alpha was closed to make room for Beta.
        assert_eq!(runtime.open_projects(), vec![b.clone()]);
        // Using Alpha again swaps them back.
        assert_eq!(runtime.project(&a).unwrap().id, a);
        assert_eq!(runtime.open_projects(), vec![a]);
        runtime.shutdown();
    }

    #[test]
    fn refuses_to_open_past_the_cap_while_every_project_is_in_use() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = runtime(dir.path(), 1);
        let a = runtime
            .create_project("Alpha", false, None)
            .unwrap()
            .project
            .id;
        let b = runtime
            .create_project("Beta", false, None)
            .unwrap()
            .project
            .id;
        assert_eq!(runtime.open_projects(), vec![b.clone()]);
        // A call holding Beta's handle keeps it open, so Alpha can't open.
        let held = runtime.handle(&b).unwrap();
        let refused = runtime.project(&a).unwrap_err();
        assert_eq!(refused.code, ErrorCode::QueueFull);
        assert_eq!(runtime.open_projects(), vec![b.clone()]);
        drop(held);
        assert_eq!(runtime.project(&a).unwrap().id, a);
        assert_eq!(runtime.open_projects(), vec![a]);
        runtime.shutdown();
    }

    #[test]
    fn a_subscription_reopen_closes_the_unused_project_before_opening() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = runtime(dir.path(), 1);
        let a = runtime
            .create_project("Alpha", false, None)
            .unwrap()
            .project
            .id;
        let b = runtime
            .create_project("Beta", false, None)
            .unwrap()
            .project
            .id;
        let beta = Arc::downgrade(&lock(&runtime.shared.open)[&b]);
        // The hub's path, which can't ask who is present.
        let alpha = runtime.shared.handle(&a, WhenFull::CloseUnused).unwrap();
        assert_eq!(alpha.id, a);
        // Beta's handle is gone, so its writer stopped before Alpha opened.
        assert!(beta.upgrade().is_none());
        assert_eq!(runtime.open_projects(), vec![a.clone()]);
        // While Alpha is held, Beta can't take its place.
        let refused = runtime
            .shared
            .handle(&b, WhenFull::CloseUnused)
            .unwrap_err();
        assert_eq!(refused.code, ErrorCode::QueueFull);
        drop(alpha);
        runtime.shutdown();
    }

    #[test]
    fn nothing_opens_while_a_project_is_still_closing_to_make_room() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = runtime(dir.path(), 1);
        let a = runtime
            .create_project("Alpha", false, None)
            .unwrap()
            .project
            .id;
        let b = runtime
            .create_project("Beta", false, None)
            .unwrap()
            .project
            .id;
        assert_eq!(runtime.open_projects(), vec![b.clone()]);
        // Stand in for a close that is still under way.
        let closing = lock(&runtime.shared.turnover);
        let (done, finished) = std::sync::mpsc::channel();
        let (runtime_ref, alpha) = (&runtime, &a);
        std::thread::scope(|scope| {
            let opener = scope.spawn(move || {
                let opened = runtime_ref.project(alpha).map(|project| project.id);
                done.send(()).unwrap();
                opened
            });
            // Alpha waits: Beta still counts against the cap until it is gone.
            assert!(finished.recv_timeout(Duration::from_millis(200)).is_err());
            assert_eq!(runtime.open_projects(), vec![b.clone()]);
            drop(closing);
            assert_eq!(opener.join().unwrap().unwrap(), a);
        });
        assert_eq!(runtime.open_projects(), vec![a]);
        runtime.shutdown();
    }
}
