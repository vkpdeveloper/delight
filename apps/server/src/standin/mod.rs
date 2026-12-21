//! An in-memory stand-in for the three runtime boundaries
//! ([`ToolHandler`], [`SyncHub`] and [`Lifecycle`]), so the runtime runs end
//! to end before the real document store, MCP tools and sync hub land.
//! W2-01 replaces it with those crates.
//!
//! Each open project lives in memory on its own worker ([`project`]) and is
//! written to `<name>.delight.json` in the projects directory a moment after
//! it changes and when it closes. The format is the stand-in's own: it is not
//! a `.delight` file. Writes follow the shared contract (expectations,
//! replay, atomic batches, links, agent cursors), for the page, artboard and
//! node ops listed in [`doc`]; every other op and tool says it isn't
//! available yet. No checks run, and results say so.

pub mod doc;
pub mod order;
pub mod project;

use crate::actors::Actors;
use crate::boundary::{
    BoxFuture, Connection, ConnectionId, Lifecycle, Outbox, SyncHub, ToolCall, ToolHandler,
};
use crate::config::Config;
use crate::files::{EXTENSION, slug};
use crate::metrics::Metrics;
use crate::util::{lock, write_private};
use delight_protocol::{
    Actor, AgentSessionId, DesignLink, Enforcement, ErrorCode, Op, Project, ProjectId,
    ProtocolError, SubscriptionId, WriteRequest,
    mcp::{
        CanvasInput, CanvasOutput, ContextInput, ContextOutput, FindInput, ProjectAction,
        ProjectInput, ProjectOutput, ProjectSummary, ReadInput, ResolvedLink, SelectionInput,
        SelectionOutput, check_agent_identity,
    },
    sync::{ClientMessage, ErrorMessage, ServerMessage, Subscription, WriteAccepted},
};
use doc::{Doc, Saved};
use project::{Doing, Handle, Settings};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

/// The stand-in keeps its own format beside real project files.
const STANDIN_SUFFIX: &str = ".json";
const MAX_SUBSCRIPTIONS_PER_CONNECTION: usize = 512;
const MAX_PROJECT_FILE_BYTES: u64 = 256 * 1024 * 1024;

pub struct Standin {
    me: Weak<Standin>,
    dir: PathBuf,
    settings: Settings,
    max_open: usize,
    /// Memory budget for open projects, measured by their saved size.
    budget: usize,
    idle_timeout: Duration,
    metrics: Arc<Metrics>,
    actors: Actors,
    open: Mutex<HashMap<ProjectId, Arc<Handle>>>,
    /// Projects being saved and closed. Opening one again waits here, so it
    /// never reads the file before the close has written it.
    closing: Mutex<HashMap<ProjectId, Gate>>,
    /// Project file for each project ID seen in the directory.
    files: Mutex<HashMap<ProjectId, String>>,
    connections: Mutex<HashMap<ConnectionId, Viewer>>,
    sessions: Mutex<HashMap<AgentSessionId, AgentState>>,
}

struct Viewer {
    actor: Actor,
    outbox: Outbox,
    subscriptions: HashMap<SubscriptionId, ProjectId>,
    projects: HashSet<ProjectId>,
}

#[derive(Default)]
struct AgentState {
    actor: Option<Actor>,
    projects: HashSet<ProjectId>,
}

/// Just the part of a stand-in file the directory listing needs.
#[derive(Deserialize)]
struct Header {
    project: Project,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenStats {
    project_id: ProjectId,
    file_name: String,
    subscribers: usize,
    idle_seconds: u64,
    bytes: usize,
}

fn invalid(message: impl Into<String>) -> ProtocolError {
    ProtocolError::new(ErrorCode::InvalidRequest, message)
}

fn arguments<T: DeserializeOwned>(tool: &str, value: Value) -> Result<T, ProtocolError> {
    serde_json::from_value(value).map_err(|err| {
        invalid(format!(
            "The `{tool}` arguments don't match its schema: {err}."
        ))
        .with_next_action("Check the tool's input schema and retry.")
    })
}

fn not_yet(tool: &str) -> ProtocolError {
    invalid(format!("`{tool}` isn't available in this build yet.")).with_next_action(
        "Use `context`, `find`, `read`, `selection`, `canvas` and `write` for now.",
    )
}

fn to_value<T: Serialize>(value: &T) -> Result<Value, ProtocolError> {
    serde_json::to_value(value)
        .map_err(|err| ProtocolError::new(ErrorCode::Internal, format!("Encoding failed: {err}.")))
}

/// Whether a token limited to `allowed` files may use `file`. Pairing names
/// `.delight` files; the stand-in's own file for one is `<name>.delight.json`.
fn allows(allowed: &[String], file: &str) -> bool {
    let stem = file.strip_suffix(STANDIN_SUFFIX).unwrap_or(file);
    allowed.is_empty() || allowed.iter().any(|a| a == file || a == stem)
}

/// The stand-in file for a name given as `x.delight` or `x.delight.json`.
fn standin_file(name: &str) -> Result<String, ProtocolError> {
    let name = name.trim();
    let base = name.strip_suffix(STANDIN_SUFFIX).unwrap_or(name);
    let base = crate::files::file_name(base).map_err(|e| e.0)?;
    Ok(format!("{base}{STANDIN_SUFFIX}"))
}

/// Whether `path` is a plain file, not a link that could lead out of the
/// projects folder.
fn plain_file(path: &Path) -> Option<std::fs::Metadata> {
    std::fs::symlink_metadata(path)
        .ok()
        .filter(|meta| meta.file_type().is_file())
}

fn read_header(path: &Path) -> Option<Project> {
    let meta = plain_file(path)?;
    if meta.len() > MAX_PROJECT_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice::<Header>(&bytes)
        .ok()
        .map(|h| h.project)
}

type Gate = Arc<tokio::sync::Mutex<()>>;

/// A project taken out of `open` that is being saved and stopped.
struct Closing {
    handle: Arc<Handle>,
    gate: Gate,
    guard: tokio::sync::OwnedMutexGuard<()>,
}

fn denied(file: &str) -> ProtocolError {
    ProtocolError::new(
        ErrorCode::PermissionDenied,
        format!("This agent's credential doesn't cover `{file}`."),
    )
    .with_next_action("Ask the person to pair the agent with this project, or use another project.")
}

impl Standin {
    pub fn new(config: &Config, metrics: Arc<Metrics>) -> Arc<Self> {
        let limits = &config.limits;
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            dir: config.projects_dir.clone(),
            settings: Settings {
                base: config.base_url(),
                queue_depth: limits.queue_depth,
                per_caller: limits.per_caller_queue,
                presence_ttl: limits.agent_presence_ttl,
            },
            max_open: limits.max_open_projects.max(1),
            budget: limits.cache_budget_bytes,
            idle_timeout: limits.idle_timeout,
            metrics,
            actors: Actors::new(),
            open: Mutex::new(HashMap::new()),
            closing: Mutex::new(HashMap::new()),
            files: Mutex::new(HashMap::new()),
            connections: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
        })
    }

    fn this(&self) -> Arc<Self> {
        self.me.upgrade().expect("the stand-in outlives its calls")
    }

    /// Marks a handle just taken out of `open` as closing. Call it while
    /// still holding the `open` lock, so an open in between can't miss both.
    fn mark_closing(&self, handle: Arc<Handle>) -> Closing {
        let gate: Gate = Arc::new(tokio::sync::Mutex::new(()));
        let guard = gate.clone().try_lock_owned().expect("a new lock is free");
        lock(&self.closing).insert(handle.id.clone(), gate.clone());
        Closing {
            handle,
            gate,
            guard,
        }
    }

    /// Saves and stops a project marked with `mark_closing`.
    async fn finish_close(&self, closing: Closing) {
        let Closing {
            handle,
            gate,
            guard,
        } = closing;
        handle.close().await;
        let mut map = lock(&self.closing);
        if map.get(&handle.id).is_some_and(|g| Arc::ptr_eq(g, &gate)) {
            map.remove(&handle.id);
        }
        drop(map);
        drop(guard);
    }

    /// Waits until a close of `id` that is under way has saved the file.
    async fn wait_closed(&self, id: &ProjectId) {
        let gate = lock(&self.closing).get(id).cloned();
        if let Some(gate) = gate {
            drop(gate.lock().await);
        }
    }

    fn link(&self, project: &ProjectId) -> String {
        format!(
            "{}{}",
            self.settings.base,
            DesignLink::project(project.clone()).to_path()
        )
    }

    /// Reads the projects directory and remembers which file holds which
    /// project.
    async fn scan(&self) -> Vec<(String, Project)> {
        let dir = self.dir.clone();
        let found = tokio::task::spawn_blocking(move || {
            let mut found = Vec::new();
            let Ok(entries) = std::fs::read_dir(&dir) else {
                return found;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if !name.ends_with(&format!("{EXTENSION}{STANDIN_SUFFIX}")) {
                    continue;
                }
                if let Some(project) = read_header(&entry.path()) {
                    found.push((name, project));
                }
            }
            found.sort_by(|a, b| a.0.cmp(&b.0));
            found
        })
        .await
        .unwrap_or_default();
        let mut files = lock(&self.files);
        for (name, project) in &found {
            files.insert(project.id.clone(), name.clone());
        }
        found
    }

    async fn file_of(&self, id: &ProjectId) -> Result<String, ProtocolError> {
        if let Some(file) = lock(&self.files).get(id).cloned() {
            return Ok(file);
        }
        self.scan().await;
        lock(&self.files).get(id).cloned().ok_or_else(|| {
            ProtocolError::new(
                ErrorCode::NotFound,
                format!("No project `{id}` in the projects folder."),
            )
            .with_next_action("Call `project` with `action: \"list\"` to see the projects.")
        })
    }

    /// The open project, opening it from its file if needed.
    async fn handle(
        &self,
        id: &ProjectId,
        allowed: &[String],
    ) -> Result<Arc<Handle>, ProtocolError> {
        let existing = lock(&self.open).get(id).cloned();
        let handle = match existing {
            Some(handle) => handle,
            None => {
                self.wait_closed(id).await;
                let file = self.file_of(id).await?;
                if !allows(allowed, &file) {
                    return Err(denied(&file));
                }
                self.load(file, None).await?
            }
        };
        if !allows(allowed, &handle.file_name) {
            return Err(denied(&handle.file_name));
        }
        Ok(handle)
    }

    /// Opens `file`, or creates it with `doc` when given.
    async fn load(&self, file: String, doc: Option<Doc>) -> Result<Arc<Handle>, ProtocolError> {
        let path = self.dir.join(&file);
        let created = doc.is_some();
        let (doc, bytes) = match doc {
            Some(doc) => {
                let saved = serde_json::to_vec(&doc.saved()).map_err(|e| {
                    ProtocolError::new(ErrorCode::Internal, format!("Encoding failed: {e}."))
                })?;
                let bytes = saved.len();
                let target = path.clone();
                tokio::task::spawn_blocking(move || {
                    if std::fs::symlink_metadata(&target).is_ok() {
                        return Err(ProtocolError::new(
                            ErrorCode::Conflict,
                            "A project file with that name already exists.",
                        )
                        .with_next_action("Pick another `fileName`, or open the existing one."));
                    }
                    write_private(&target, &saved).map_err(io_error)
                })
                .await
                .map_err(join_error)??;
                (doc, bytes)
            }
            None => {
                let source = path.clone();
                let (saved, bytes): (Saved, usize) = tokio::task::spawn_blocking(move || {
                    let Some(meta) = plain_file(&source) else {
                        return Err(ProtocolError::new(
                            ErrorCode::PermissionDenied,
                            "That project isn't a plain file in the projects folder.",
                        )
                        .with_next_action("Move the file itself into the projects folder."));
                    };
                    if meta.len() > MAX_PROJECT_FILE_BYTES {
                        return Err(ProtocolError::new(
                            ErrorCode::PayloadTooLarge,
                            "That project file is too large to open.",
                        ));
                    }
                    let bytes = std::fs::read(&source).map_err(io_error)?;
                    let saved = serde_json::from_slice(&bytes).map_err(|e| {
                        ProtocolError::new(
                            ErrorCode::IntegrityFailed,
                            format!("The project file can't be read: {e}."),
                        )
                    })?;
                    Ok((saved, bytes.len()))
                })
                .await
                .map_err(join_error)??;
                (Doc::from_saved(saved), bytes)
            }
        };
        let id = doc.project.id.clone();
        let handle = Handle::open(doc, path, file.clone(), bytes, self.settings.clone())
            .map_err(io_error)?;
        let (handle, evicted) = {
            let mut open = lock(&self.open);
            if let Some(existing) = open.get(&id) {
                // Someone else opened it meanwhile; ours closes when dropped.
                (existing.clone(), Vec::new())
            } else {
                let mut evicted = Vec::new();
                if open.len() >= self.max_open {
                    let idle = open
                        .values()
                        .filter(|h| !h.busy())
                        .max_by_key(|h| h.idle_for())
                        .map(|h| h.id.clone());
                    match idle {
                        Some(idle) => {
                            evicted.extend(open.remove(&idle).map(|h| self.mark_closing(h)));
                        }
                        None => {
                            return Err(ProtocolError::new(
                                ErrorCode::QueueFull,
                                format!("{} projects are already open and in use.", self.max_open),
                            )
                            .with_retry_after_ms(5_000)
                            .with_next_action(
                                "Close a project you are done with, or retry shortly.",
                            ));
                        }
                    }
                }
                open.insert(id.clone(), handle.clone());
                evicted.extend(self.over_budget(&mut open, Some(&id)));
                (handle, evicted)
            }
        };
        lock(&self.files).insert(id, file);
        for closing in evicted {
            tracing::info!(file = %closing.handle.file_name, "closing a project to stay within the memory budget");
            self.finish_close(closing).await;
        }
        if created {
            tracing::info!(file = %handle.file_name, "created a project");
        }
        Ok(handle)
    }

    fn session_actor(&self, session: &AgentSessionId) -> Option<Actor> {
        lock(&self.sessions)
            .get(session)
            .and_then(|s| s.actor.clone())
    }

    fn note_project(&self, session: &AgentSessionId, project: &ProjectId) {
        lock(&self.sessions)
            .entry(session.clone())
            .or_default()
            .projects
            .insert(project.clone());
    }

    async fn summary(
        &self,
        handle: &Handle,
        caller: &str,
    ) -> Result<ProjectSummary, ProtocolError> {
        let project = handle.run(caller, |w| w.doc.project.clone()).await?;
        Ok(ProjectSummary {
            link: self.link(&project.id),
            project,
            file_name: handle.file_name.clone(),
            missing: false,
        })
    }

    // ---- tools ----

    async fn tool(self: Arc<Self>, call: ToolCall) -> Result<Value, ProtocolError> {
        let ToolCall {
            session_id,
            client,
            allowed_files,
            name,
            arguments: args,
        } = call;
        let actor = self.session_actor(&session_id);
        if name != "context" {
            check_agent_identity(&name, &args, actor.as_ref().and_then(|a| a.agent.as_ref()))?;
        }
        let caller = session_id.to_string();
        match name.as_str() {
            "project" => {
                self.project(arguments(&name, args)?, &allowed_files, &caller)
                    .await
            }
            "context" => {
                let input: ContextInput = arguments(&name, args)?;
                let handle = self.handle(&input.project_id, &allowed_files).await?;
                let actor = self
                    .actors
                    .declare(&session_id, &client, &input.project_id, &input.agent)
                    .map_err(|e| e.0)?;
                {
                    let mut sessions = lock(&self.sessions);
                    let state = sessions.entry(session_id.clone()).or_default();
                    state.actor = Some(actor.clone());
                    state.projects.insert(input.project_id.clone());
                }
                let link = self.link(&input.project_id);
                let output = handle
                    .run(&caller, move |w| {
                        w.agent_presence(
                            &session_id,
                            &actor,
                            Doing::reading(input.page_id.clone(), None),
                        );
                        ContextOutput {
                            project: w.doc.project.clone(),
                            actor,
                            pages: w.doc.outlines(input.page_id.as_ref()),
                            enforcement: Enforcement::Guided,
                            rules: Vec::new(),
                            collections: Vec::new(),
                            components: Vec::new(),
                            flows: Vec::new(),
                            link,
                            next_cursor: None,
                        }
                    })
                    .await?;
                to_value(&output)
            }
            "selection" => {
                let input: SelectionInput = arguments(&name, args)?;
                let handle = self.handle(&input.project_id, &allowed_files).await?;
                let link = match &input.link {
                    Some(text) => {
                        let link = DesignLink::parse(text).ok_or_else(|| {
                            invalid("That isn't a Delight design link.").with_path("link")
                        })?;
                        if link.project_id != input.project_id {
                            return Err(
                                invalid("The link points at another project.").with_path("link")
                            );
                        }
                        Some(link)
                    }
                    None => None,
                };
                let output = handle
                    .run(&caller, move |w| SelectionOutput {
                        selections: w.selections(),
                        resolved: link.map(|link| {
                            let (found, fallback, explanation) = w.resolve(&link);
                            ResolvedLink {
                                link,
                                found,
                                fallback,
                                explanation,
                            }
                        }),
                    })
                    .await?;
                to_value(&output)
            }
            "find" => {
                let input: FindInput = arguments(&name, args)?;
                let handle = self.handle(&input.project_id, &allowed_files).await?;
                self.note_project(&session_id, &input.project_id);
                let output = handle
                    .run(&caller, move |w| {
                        if let Some(actor) = &actor {
                            let doing =
                                Doing::reading(input.page_id.clone(), input.artboard_id.clone());
                            w.agent_presence(&session_id, actor, doing);
                        }
                        w.doc.find(&input, &w.base)
                    })
                    .await?;
                to_value(&output)
            }
            "read" => {
                let input: ReadInput = arguments(&name, args)?;
                let handle = self.handle(&input.project_id, &allowed_files).await?;
                self.note_project(&session_id, &input.project_id);
                let output = handle
                    .run(&caller, move |w| {
                        if let Some(actor) = &actor {
                            let artboard = input.artboard_id.clone().or_else(|| {
                                input.node_id.as_ref().and_then(|n| w.doc.node_artboard(n))
                            });
                            w.agent_presence(
                                &session_id,
                                actor,
                                Doing::reading(input.page_id.clone(), artboard),
                            );
                        }
                        w.doc.read(&input)
                    })
                    .await??;
                to_value(&output)
            }
            "canvas" => {
                let input: CanvasInput = arguments(&name, args)?;
                let handle = self.handle(&input.project_id, &allowed_files).await?;
                self.note_project(&session_id, &input.project_id);
                let request = if input.ops.is_empty() {
                    None
                } else {
                    if let Some(index) = input.ops.iter().position(|op| !canvas_op(op)) {
                        return Err(invalid(
                            "`canvas` takes page and artboard ops; use `write` for layers.",
                        )
                        .with_op_index(index as u32));
                    }
                    let operation_id = input.operation_id.clone().ok_or_else(|| {
                        invalid("Changes need an `operationId`.").with_path("operationId")
                    })?;
                    let expect = input.expect.clone().ok_or_else(|| {
                        invalid("Changes need `expect` with the revisions you read.")
                            .with_path("expect")
                    })?;
                    Some(WriteRequest {
                        project_id: input.project_id.clone(),
                        operation_id,
                        expect,
                        ops: input.ops,
                        dry_run: input.dry_run,
                        label: input.label,
                    })
                };
                let started = Instant::now();
                let page = input.page_id;
                let output = handle
                    .run(&caller, move |w| {
                        let result = match request {
                            Some(request) => {
                                let actor = actor.expect("checked by the identity check");
                                Some(w.write(&request, &actor, Some(&session_id))?)
                            }
                            None => None,
                        };
                        Ok::<_, ProtocolError>(CanvasOutput {
                            pages: w.doc.outlines(page.as_ref()),
                            result,
                        })
                    })
                    .await??;
                if output.result.is_some() {
                    self.metrics.record("write", started.elapsed());
                }
                to_value(&output)
            }
            "write" => {
                let request: WriteRequest = arguments(&name, args)?;
                let handle = self.handle(&request.project_id, &allowed_files).await?;
                self.note_project(&session_id, &request.project_id);
                let actor = actor.ok_or_else(|| {
                    ProtocolError::new(ErrorCode::AgentIdentityRequired, "Call `context` first.")
                })?;
                let started = Instant::now();
                let result = handle
                    .run(&caller, move |w| {
                        w.write(&request, &actor, Some(&session_id))
                    })
                    .await??;
                self.metrics.record("write", started.elapsed());
                to_value(&result)
            }
            other => Err(not_yet(other)),
        }
    }

    async fn project(
        &self,
        input: ProjectInput,
        allowed: &[String],
        caller: &str,
    ) -> Result<Value, ProtocolError> {
        let projects = match input.action {
            ProjectAction::List => {
                let mut out = Vec::new();
                for (file, project) in self.scan().await {
                    if !allows(allowed, &file) {
                        continue;
                    }
                    let open = lock(&self.open).get(&project.id).cloned();
                    let project = match open {
                        Some(handle) => handle.run(caller, |w| w.doc.project.clone()).await?,
                        None => project,
                    };
                    out.push(ProjectSummary {
                        link: self.link(&project.id),
                        project,
                        file_name: file,
                        missing: false,
                    });
                }
                out
            }
            ProjectAction::Open => {
                let handle = match (&input.project_id, &input.file_name) {
                    (Some(id), _) => self.handle(id, allowed).await?,
                    (None, Some(file)) => {
                        let file = standin_file(file)?;
                        if !allows(allowed, &file) {
                            return Err(denied(&file));
                        }
                        let found = self
                            .scan()
                            .await
                            .into_iter()
                            .find(|(name, _)| *name == file);
                        let Some((_, project)) = found else {
                            return Err(ProtocolError::new(
                                ErrorCode::NotFound,
                                format!("No project file `{file}`."),
                            )
                            .with_next_action("Call `project` with `action: \"list\"`."));
                        };
                        self.handle(&project.id, allowed).await?
                    }
                    (None, None) => {
                        return Err(invalid("Name the project with `projectId` or `fileName`."));
                    }
                };
                vec![self.summary(&handle, caller).await?]
            }
            ProjectAction::Create => {
                let name = input
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|n| !n.is_empty())
                    .unwrap_or("Untitled")
                    .chars()
                    .take(200)
                    .collect::<String>();
                let file = match &input.file_name {
                    Some(file) => standin_file(file)?,
                    None => {
                        let taken: HashSet<String> = self
                            .scan()
                            .await
                            .into_iter()
                            .map(|(file, _)| file)
                            .collect();
                        let stem = slug(&name);
                        (1..)
                            .map(|n| match n {
                                1 => format!("{stem}{EXTENSION}{STANDIN_SUFFIX}"),
                                n => format!("{stem}-{n}{EXTENSION}{STANDIN_SUFFIX}"),
                            })
                            .find(|file| !taken.contains(file) && !self.dir.join(file).exists())
                            .expect("an unused name exists")
                    }
                };
                if !allows(allowed, &file) {
                    return Err(denied(&file));
                }
                let handle = self.load(file, Some(Doc::new(&name))).await?;
                vec![self.summary(&handle, caller).await?]
            }
            ProjectAction::Close => {
                let id = input.project_id.clone().ok_or_else(|| {
                    invalid("Name the project to close with `projectId`.").with_path("projectId")
                })?;
                let handle = self.handle(&id, allowed).await?;
                let summary = self.summary(&handle, caller).await?;
                // Viewers keep a project open; closing only frees it when
                // nobody is looking.
                if handle.subscribers() == 0 {
                    let removed = {
                        let mut open = lock(&self.open);
                        open.remove(&id).map(|h| self.mark_closing(h))
                    };
                    if let Some(removed) = removed {
                        self.finish_close(removed).await;
                    }
                }
                vec![summary]
            }
            ProjectAction::Rename | ProjectAction::Duplicate | ProjectAction::ExportCopy => {
                return Err(
                    invalid("This project action isn't available in this build yet.")
                        .with_next_action(
                            "Rename a project with `canvas` and a `renameProject` op.",
                        ),
                );
            }
        };
        to_value(&ProjectOutput { projects })
    }

    // ---- sync ----

    fn viewer(&self, connection: ConnectionId) -> Option<(Actor, Outbox)> {
        lock(&self.connections)
            .get(&connection)
            .map(|v| (v.actor.clone(), v.outbox.clone()))
    }

    async fn sync(self: Arc<Self>, connection: ConnectionId, message: ClientMessage) {
        let Some((actor, outbox)) = self.viewer(connection) else {
            return;
        };
        let caller = format!("ws-{connection}");
        let fail = |request_id: Option<String>, error: ProtocolError| {
            outbox.send(ServerMessage::Error(Box::new(ErrorMessage {
                request_id,
                error,
            })));
        };
        match message {
            ClientMessage::Subscribe(subscribe) => {
                let request_id = subscribe.request_id.clone();
                let project = match &subscribe.subscription {
                    Subscription::Outline(s)
                    | Subscription::Library(s)
                    | Subscription::Presence(s) => s.project_id.clone(),
                    Subscription::Artboard(s) => s.project_id.clone(),
                    Subscription::Issues(s) => s.project_id.clone(),
                };
                let count = lock(&self.connections)
                    .get(&connection)
                    .map_or(0, |v| v.subscriptions.len());
                if count >= MAX_SUBSCRIPTIONS_PER_CONNECTION {
                    fail(
                        Some(request_id),
                        ProtocolError::new(
                            ErrorCode::RateLimited,
                            "Too many subscriptions on this connection.",
                        )
                        .with_next_action("Unsubscribe from what is no longer shown."),
                    );
                    return;
                }
                let handle = match self.handle(&project, &[]).await {
                    Ok(handle) => handle,
                    Err(error) => return fail(Some(request_id), error),
                };
                let sink = outbox.clone();
                let result = handle
                    .run(&caller, move |w| {
                        w.subscribe(
                            connection,
                            sink,
                            subscribe.request_id,
                            subscribe.subscription,
                        )
                    })
                    .await
                    .and_then(|r| r);
                match result {
                    Ok(id) => {
                        let mut connections = lock(&self.connections);
                        if let Some(viewer) = connections.get_mut(&connection) {
                            viewer.subscriptions.insert(id, project.clone());
                            viewer.projects.insert(project);
                        } else {
                            // The viewer left while subscribing.
                            drop(connections);
                            tokio::spawn(async move {
                                let _ = handle
                                    .run("cleanup", move |w| w.drop_connection(connection))
                                    .await;
                            });
                        }
                    }
                    Err(error) => fail(Some(request_id), error),
                }
            }
            ClientMessage::Unsubscribe(unsubscribe) => {
                let project = lock(&self.connections)
                    .get_mut(&connection)
                    .and_then(|v| v.subscriptions.remove(&unsubscribe.subscription_id));
                let handle = project.and_then(|p| lock(&self.open).get(&p).cloned());
                if let Some(handle) = handle {
                    let id = unsubscribe.subscription_id;
                    let _ = handle.run(&caller, move |w| w.unsubscribe(&id)).await;
                }
            }
            ClientMessage::Write(write) => {
                let request_id = write.request_id;
                let request = *write.request;
                let handle = match self.handle(&request.project_id, &[]).await {
                    Ok(handle) => handle,
                    Err(error) => return fail(Some(request_id), error),
                };
                let started = Instant::now();
                let result = handle
                    .run(&caller, move |w| w.write(&request, &actor, None))
                    .await
                    .and_then(|r| r);
                self.metrics.record("write", started.elapsed());
                match result {
                    Ok(result) => {
                        outbox.send(ServerMessage::WriteAccepted(Box::new(WriteAccepted {
                            request_id,
                            result,
                        })));
                    }
                    Err(error) => fail(Some(request_id), error),
                }
            }
            ClientMessage::Presence(presence) => {
                let handle = match self.handle(&presence.project_id, &[]).await {
                    Ok(handle) => handle,
                    Err(error) => return fail(None, error),
                };
                if let Some(viewer) = lock(&self.connections).get_mut(&connection) {
                    viewer.projects.insert(presence.project_id.clone());
                }
                let update = presence.update;
                let _ = handle
                    .run(&caller, move |w| {
                        w.person_presence(connection, actor, update)
                    })
                    .await;
            }
            ClientMessage::Resync(resync) => {
                let project = lock(&self.connections)
                    .get(&connection)
                    .and_then(|v| v.subscriptions.get(&resync.subscription_id).cloned());
                let handle = project.and_then(|p| lock(&self.open).get(&p).cloned());
                let Some(handle) = handle else {
                    return fail(
                        None,
                        ProtocolError::new(ErrorCode::NotFound, "That subscription has ended.")
                            .with_next_action("Subscribe again."),
                    );
                };
                let id = resync.subscription_id;
                let result = handle
                    .run(&caller, move |w| w.resync(&id))
                    .await
                    .and_then(|r| r);
                if let Err(error) = result {
                    fail(None, error);
                }
            }
            // The live channel answers these itself.
            ClientMessage::Hello(_) | ClientMessage::Ping(_) => {}
        }
    }

    /// Closes projects nobody has used for a while.
    /// Closes the least recently used projects that nothing needs until the
    /// open ones fit the memory budget, never closing `keep`. Projects in use
    /// stay open even over budget, and close once they're free.
    fn over_budget(
        &self,
        open: &mut HashMap<ProjectId, Arc<Handle>>,
        keep: Option<&ProjectId>,
    ) -> Vec<Closing> {
        let mut total: usize = open.values().map(|h| h.bytes()).sum();
        if total <= self.budget {
            return Vec::new();
        }
        let mut idle: Vec<&Arc<Handle>> = open
            .values()
            .filter(|h| Some(&h.id) != keep && !h.busy())
            .collect();
        idle.sort_by_key(|h| std::cmp::Reverse(h.idle_for()));
        let mut chosen = Vec::new();
        for handle in idle {
            if total <= self.budget {
                break;
            }
            total = total.saturating_sub(handle.bytes());
            chosen.push(handle.id.clone());
        }
        chosen
            .iter()
            .filter_map(|id| open.remove(id))
            .map(|h| self.mark_closing(h))
            .collect()
    }

    fn close_idle(&self) {
        let idle: Vec<Closing> = {
            let mut open = lock(&self.open);
            let ids: Vec<ProjectId> = open
                .values()
                .filter(|h| !h.busy() && h.idle_for() >= self.idle_timeout)
                .map(|h| h.id.clone())
                .collect();
            let mut idle: Vec<Closing> = ids
                .iter()
                .filter_map(|id| open.remove(id))
                .map(|h| self.mark_closing(h))
                .collect();
            idle.extend(self.over_budget(&mut open, None));
            idle
        };
        for closing in idle {
            tracing::info!(file = %closing.handle.file_name, "closing an idle project");
            let me = self.this();
            tokio::spawn(async move { me.finish_close(closing).await });
        }
    }
}

fn canvas_op(op: &Op) -> bool {
    matches!(
        op,
        Op::CreateArtboard(_)
            | Op::UpdateArtboard(_)
            | Op::MoveArtboard(_)
            | Op::DuplicateArtboard(_)
            | Op::DeleteArtboard(_)
            | Op::CreatePage(_)
            | Op::RenamePage(_)
            | Op::MovePage(_)
            | Op::DuplicatePage(_)
            | Op::DeletePage(_)
            | Op::RenameProject(_)
    )
}

fn io_error(err: std::io::Error) -> ProtocolError {
    crate::error::Error::io(err, "the project file").0
}

fn join_error(err: tokio::task::JoinError) -> ProtocolError {
    ProtocolError::new(ErrorCode::Internal, format!("A file task failed: {err}."))
}

impl ToolHandler for Standin {
    fn call(&self, call: ToolCall) -> BoxFuture<Result<Value, ProtocolError>> {
        Box::pin(self.this().tool(call))
    }

    fn session_closed(&self, session_id: &AgentSessionId) {
        self.actors.release(session_id);
        let state = lock(&self.sessions).remove(session_id);
        let Some(state) = state else { return };
        let handles: Vec<Arc<Handle>> = {
            let open = lock(&self.open);
            state
                .projects
                .iter()
                .filter_map(|p| open.get(p).cloned())
                .collect()
        };
        if handles.is_empty() || tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        let session = session_id.clone();
        tokio::spawn(async move {
            for handle in handles {
                let session = session.clone();
                let _ = handle
                    .run("cleanup", move |w| w.drop_session(&session))
                    .await;
            }
        });
    }
}

impl SyncHub for Standin {
    fn connected(&self, connection: Connection) {
        lock(&self.connections).insert(
            connection.id,
            Viewer {
                actor: connection.actor,
                outbox: connection.outbox,
                subscriptions: HashMap::new(),
                projects: HashSet::new(),
            },
        );
    }

    fn message(&self, connection: ConnectionId, message: ClientMessage) -> BoxFuture<()> {
        Box::pin(self.this().sync(connection, message))
    }

    fn disconnected(&self, connection: ConnectionId) {
        let Some(viewer) = lock(&self.connections).remove(&connection) else {
            return;
        };
        let handles: Vec<Arc<Handle>> = {
            let open = lock(&self.open);
            viewer
                .projects
                .iter()
                .filter_map(|p| open.get(p).cloned())
                .collect()
        };
        if handles.is_empty() || tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        tokio::spawn(async move {
            for handle in handles {
                let _ = handle
                    .run("cleanup", move |w| w.drop_connection(connection))
                    .await;
            }
        });
    }
}

impl Lifecycle for Standin {
    fn name(&self) -> &'static str {
        "in-memory stand-in"
    }

    /// Writes are acknowledged before the project file is written, which
    /// happens a moment later and on close.
    fn durable(&self) -> bool {
        false
    }

    fn tick(&self) {
        let open: Vec<Arc<Handle>> = lock(&self.open).values().cloned().collect();
        for handle in &open {
            handle.tick();
        }
        self.close_idle();
    }

    fn stats(&self) -> Value {
        let open: Vec<OpenStats> = lock(&self.open)
            .values()
            .map(|h| OpenStats {
                project_id: h.id.clone(),
                file_name: h.file_name.clone(),
                subscribers: h.subscribers(),
                idle_seconds: h.idle_for().as_secs(),
                bytes: h.bytes(),
            })
            .collect();
        json!({
            "backend": self.name(),
            "durable": self.durable(),
            "openProjects": open,
            "viewers": lock(&self.connections).len(),
            "agentSessions": lock(&self.sessions).len(),
            "activeAgents": self.actors.active(),
        })
    }

    fn shutdown(&self) -> BoxFuture<()> {
        let closing: Vec<Closing> = {
            let mut open = lock(&self.open);
            let handles: Vec<Arc<Handle>> = open.drain().map(|(_, h)| h).collect();
            handles.into_iter().map(|h| self.mark_closing(h)).collect()
        };
        let me = self.this();
        Box::pin(async move {
            for closing in closing {
                me.finish_close(closing).await;
            }
            // Idle closes started earlier finish too.
            let gates: Vec<Gate> = lock(&me.closing).values().cloned().collect();
            for gate in gates {
                drop(gate.lock().await);
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::ClientInfo;

    fn standin(dir: &Path) -> Arc<Standin> {
        let config = Config::local(dir.to_path_buf(), dir.join("data"));
        Standin::new(&config, Arc::new(Metrics::new()))
    }

    fn call(session: &AgentSessionId, name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            session_id: session.clone(),
            client: ClientInfo {
                name: "claude-code".into(),
                version: "2.0.0".into(),
            },
            allowed_files: Vec::new(),
            name: name.into(),
            arguments,
        }
    }

    #[tokio::test]
    async fn agents_declare_then_write_and_stay_out_of_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let s = standin(dir.path());
        let session = AgentSessionId::generate();
        let created = s
            .call(call(
                &session,
                "project",
                json!({"action": "create", "name": "Atom"}),
            ))
            .await
            .unwrap();
        let project = created["projects"][0]["project"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(created["projects"][0]["fileName"], "atom.delight.json");

        // Writing before `context` asks for the agent's identity.
        let early = s
            .call(call(
                &session,
                "canvas",
                json!({"projectId": project, "ops": [{"op": "renameProject", "name": "X"}]}),
            ))
            .await
            .unwrap_err();
        assert_eq!(early.code, ErrorCode::AgentIdentityRequired);

        let context = s
            .call(call(
                &session,
                "context",
                json!({"projectId": project, "agent": {"model": "a-model", "reasoningEffort": "high"}}),
            ))
            .await
            .unwrap();
        assert_eq!(context["actor"]["agent"]["clientKind"], "claudeCode");
        let page = context["pages"][0]["page"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let revision = context["project"]["documentRevision"].as_u64().unwrap();

        let canvas = s
            .call(call(
                &session,
                "canvas",
                json!({
                    "projectId": project,
                    "operationId": "op-1",
                    "expect": {"generation": 0, "document": revision},
                    "ops": [{"op": "createArtboard", "pageId": page, "name": "Home", "x": 0, "y": 0, "width": 1440, "height": 900}],
                }),
            ))
            .await
            .unwrap();
        let artboard = canvas["result"]["created"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(
            canvas["result"]["checks"]["visual"]["status"],
            "unavailable"
        );

        let mut revisions = serde_json::Map::new();
        revisions.insert(artboard.clone(), json!(1));
        let write = json!({
            "projectId": project,
            "operationId": "op-2",
            "expect": {"generation": 0, "artboards": revisions},
            "ops": [{"op": "insertNodes", "parent": {"artboardId": artboard}, "position": {"kind": "end"},
                     "nodes": [{"kind": "text", "name": "Title", "props": {"content": {"kind": "string", "value": "Welcome"}}}]}],
            "label": "Adding a title",
        });
        let result = s
            .call(call(&session, "write", write.clone()))
            .await
            .unwrap();
        assert_eq!(result["artboards"][&artboard], 2);
        assert!(result["link"].as_str().unwrap().contains("node="));
        let replay = s.call(call(&session, "write", write)).await.unwrap();
        assert_eq!(replay["replayed"], true);

        let found = s
            .call(call(
                &session,
                "find",
                json!({"projectId": project, "query": "welcome"}),
            ))
            .await
            .unwrap();
        assert_eq!(found["results"][0]["kind"], "text");

        // A credential limited to another file can't see this one.
        let mut limited = call(
            &session,
            "read",
            json!({"projectId": project, "format": "outline"}),
        );
        limited.allowed_files = vec!["other.delight".into()];
        assert_eq!(
            s.call(limited).await.unwrap_err().code,
            ErrorCode::PermissionDenied
        );
        let mut allowed = call(
            &session,
            "read",
            json!({"projectId": project, "artboardId": artboard, "format": "nodes"}),
        );
        allowed.allowed_files = vec!["atom.delight".into()];
        let read = s.call(allowed).await.unwrap();
        assert_eq!(read["artboardRevision"], 2);

        let unknown = s.call(call(&session, "lint", json!({}))).await.unwrap_err();
        assert_eq!(unknown.code, ErrorCode::InvalidRequest);

        s.session_closed(&session);
        s.shutdown().await;
        let saved = std::fs::read_to_string(dir.path().join("atom.delight.json")).unwrap();
        assert!(saved.contains("Welcome"));

        // A fresh runtime finds the project on disk.
        let again = standin(dir.path());
        let list = again
            .call(call(
                &AgentSessionId::generate(),
                "project",
                json!({"action": "list"}),
            ))
            .await
            .unwrap();
        assert_eq!(list["projects"][0]["project"]["id"], project.as_str());
    }

    #[tokio::test]
    async fn open_projects_stay_within_the_memory_budget() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = Config::local(dir.path().to_path_buf(), dir.path().join("data"));
        config.limits.cache_budget_bytes = 1;
        let s = Standin::new(&config, Arc::new(Metrics::new()));
        let session = AgentSessionId::generate();
        let mut ids = Vec::new();
        for name in ["One", "Two"] {
            let created = s
                .call(call(
                    &session,
                    "project",
                    json!({"action": "create", "name": name}),
                ))
                .await
                .unwrap();
            ids.push(
                created["projects"][0]["project"]["id"]
                    .as_str()
                    .unwrap()
                    .to_string(),
            );
        }
        // Opening the second closed the first, which nothing was using.
        let open = s.stats()["openProjects"].clone();
        assert_eq!(open.as_array().unwrap().len(), 1, "{open}");
        assert_eq!(open[0]["projectId"], ids[1].as_str());
        assert!(open[0]["bytes"].as_u64().unwrap() > 0);

        // It reopens from its file when needed.
        let read = s
            .call(call(
                &session,
                "read",
                json!({"projectId": ids[0], "format": "outline"}),
            ))
            .await
            .unwrap();
        assert_eq!(read["projectId"], ids[0].as_str());
        s.shutdown().await;
    }
}
