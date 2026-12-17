//! Open projects, their serialized queues, live events and presence.
//!
//! Every open project gets one worker thread that owns its [`Document`]. Calls
//! reach the worker through a bounded queue, so changes to one project are
//! applied one at a time in arrival order, while different projects run in
//! parallel. The worker answers the caller first and only then publishes the
//! change to viewers through a bounded broadcast channel. A viewer that falls
//! behind misses events and is told to resync; it never holds up a save.

use crate::{
    config::Limits,
    engine::{Call, Document, Engine, ProjectInfo, Scope},
    error::{Error, ErrorCode, Result},
    metrics::Metrics,
    util::{lock, now_millis},
};
use axum::extract::ws::Utf8Bytes;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    panic::{AssertUnwindSafe, catch_unwind},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::{OnceCell, broadcast, mpsc, oneshot};

pub const EXTENSION: &str = ".delight";
const MAX_FILE_NAME: usize = 120;
const MAX_PRESENCE: usize = 512;

/// A message for the project's viewers, serialized once for all of them.
#[derive(Debug)]
pub struct Event {
    /// `None` reaches everyone watching the project.
    pub scope: Option<Scope>,
    /// A connection that shouldn't receive it, such as the sender of a cursor move.
    pub skip: Option<String>,
    pub text: Utf8Bytes,
    /// A short "this scope changed" note for viewers not subscribed to `scope`.
    pub notice: Option<Utf8Bytes>,
}

enum Job {
    Call {
        call: Box<Call>,
        reply: oneshot::Sender<Reply>,
        queued: Instant,
    },
    Close {
        done: oneshot::Sender<()>,
    },
}

enum Reply {
    Done(Result<Value>),
    /// The project closed before the call ran. The registry reopens it and retries once.
    Closed(Box<Call>),
}

struct PresenceEntry {
    value: Value,
    expires: Option<Instant>,
}

struct Shared {
    info: Mutex<ProjectInfo>,
    events: broadcast::Sender<Arc<Event>>,
    last_used: AtomicU64,
    memory: AtomicUsize,
    closed: AtomicBool,
    in_flight: Mutex<HashMap<String, usize>>,
    presence: Mutex<HashMap<String, PresenceEntry>>,
    metrics: Arc<Metrics>,
}

impl Shared {
    fn touch(&self) {
        self.last_used.store(now_millis(), Ordering::Relaxed);
    }
}

/// An open project. Cheap to clone through `Arc`.
pub struct Handle {
    pub file: String,
    pub path: PathBuf,
    jobs: mpsc::Sender<Job>,
    shared: Arc<Shared>,
    per_caller: usize,
}

/// Decrements a caller's in-flight count when the call finishes or is dropped.
struct InFlight {
    shared: Arc<Shared>,
    key: String,
}

impl Drop for InFlight {
    fn drop(&mut self) {
        let mut map = lock(&self.shared.in_flight);
        if let Some(count) = map.get_mut(&self.key) {
            *count -= 1;
            if *count == 0 {
                map.remove(&self.key);
            }
        }
    }
}

enum Submitted {
    Done(Result<Value>),
    Closed(Box<Call>),
}

impl Handle {
    pub fn info(&self) -> ProjectInfo {
        lock(&self.shared.info).clone()
    }

    pub fn id(&self) -> String {
        lock(&self.shared.info).id.clone()
    }

    pub fn is_closed(&self) -> bool {
        self.shared.closed.load(Ordering::Acquire)
    }

    pub fn touch(&self) {
        self.shared.touch();
    }

    pub fn memory_bytes(&self) -> usize {
        self.shared.memory.load(Ordering::Relaxed)
    }

    pub fn viewers(&self) -> usize {
        self.shared.events.receiver_count()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Arc<Event>> {
        self.touch();
        self.shared.events.subscribe()
    }

    /// Sends an event to viewers. Never waits.
    pub fn publish(&self, event: Event) {
        let _ = self.shared.events.send(Arc::new(event));
    }

    /// Records or replaces someone's presence and tells the other viewers.
    pub fn set_presence(&self, key: &str, value: Value, ttl: Option<Duration>) {
        {
            let mut map = lock(&self.shared.presence);
            if map.len() >= MAX_PRESENCE && !map.contains_key(key) {
                return;
            }
            map.insert(
                key.to_string(),
                PresenceEntry {
                    value: value.clone(),
                    expires: ttl.map(|ttl| Instant::now() + ttl),
                },
            );
        }
        let message =
            json!({ "type": "presence", "project": self.id(), "key": key, "state": value });
        self.publish(Event {
            scope: None,
            skip: Some(key.to_string()),
            text: message.to_string().into(),
            notice: None,
        });
    }

    pub fn remove_presence(&self, key: &str) {
        if lock(&self.shared.presence).remove(key).is_some() {
            self.announce_gone(key);
        }
    }

    fn announce_gone(&self, key: &str) {
        let message =
            json!({ "type": "presence", "project": self.id(), "key": key, "state": null });
        self.publish(Event {
            scope: None,
            skip: Some(key.to_string()),
            text: message.to_string().into(),
            notice: None,
        });
    }

    /// Everyone currently present, with expired agent entries dropped.
    pub fn presence(&self) -> Vec<Value> {
        self.sweep_presence();
        let map = lock(&self.shared.presence);
        map.iter()
            .map(|(key, entry)| json!({ "key": key, "state": entry.value }))
            .collect()
    }

    /// Drops presence entries whose time ran out and tells viewers they left.
    pub fn sweep_presence(&self) {
        let now = Instant::now();
        let gone: Vec<String> = {
            let mut map = lock(&self.shared.presence);
            let gone: Vec<String> = map
                .iter()
                .filter(|(_, e)| e.expires.is_some_and(|at| at <= now))
                .map(|(k, _)| k.clone())
                .collect();
            for key in &gone {
                map.remove(key);
            }
            gone
        };
        for key in gone {
            self.announce_gone(&key);
        }
    }

    pub fn has_presence(&self) -> bool {
        !lock(&self.shared.presence).is_empty()
    }

    fn reserve(&self, key: &str) -> Result<InFlight> {
        let mut map = lock(&self.shared.in_flight);
        let count = map.entry(key.to_string()).or_insert(0);
        if *count >= self.per_caller {
            return Err(Error::new(
                ErrorCode::Busy,
                "Too many of your calls are waiting on this project. Wait for some to finish.",
            )
            .retry_after(200));
        }
        *count += 1;
        Ok(InFlight {
            shared: self.shared.clone(),
            key: key.to_string(),
        })
    }

    async fn submit(&self, call: Box<Call>) -> Result<Submitted> {
        let _slot = self.reserve(&call.caller.session)?;
        self.touch();
        let (reply, answer) = oneshot::channel();
        let job = Job::Call {
            call,
            reply,
            queued: Instant::now(),
        };
        match self.jobs.try_send(job) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) => {
                return Err(Error::new(
                    ErrorCode::Busy,
                    "This project's queue is full. Try again shortly.",
                )
                .retry_after(250));
            }
            Err(mpsc::error::TrySendError::Closed(Job::Call { call, .. })) => {
                return Ok(Submitted::Closed(call));
            }
            Err(mpsc::error::TrySendError::Closed(Job::Close { .. })) => unreachable!(),
        }
        match answer.await {
            Ok(Reply::Done(result)) => Ok(Submitted::Done(result)),
            Ok(Reply::Closed(call)) => Ok(Submitted::Closed(call)),
            Err(_) => Err(Error::new(
                ErrorCode::Unavailable,
                "The project closed unexpectedly. Try again.",
            )
            .retry_after(100)),
        }
    }

    fn close(&self) -> Option<oneshot::Receiver<()>> {
        self.shared.closed.store(true, Ordering::Release);
        let (done, wait) = oneshot::channel();
        self.jobs.try_send(Job::Close { done }).ok().map(|()| wait)
    }

    /// Like `close`, but waits for room when the queue is full, so the
    /// document is always flushed at shutdown.
    async fn close_queued(&self) -> Option<oneshot::Receiver<()>> {
        self.shared.closed.store(true, Ordering::Release);
        let (done, wait) = oneshot::channel();
        self.jobs
            .send(Job::Close { done })
            .await
            .ok()
            .map(|()| wait)
    }
}

fn run_worker(mut doc: Box<dyn Document>, mut jobs: mpsc::Receiver<Job>, shared: Arc<Shared>) {
    let mut panicked = false;
    // Whoever asked for the close hears back only once the document is flushed.
    let mut closing = None;
    while let Some(job) = jobs.blocking_recv() {
        match job {
            Job::Close { done } => {
                closing = Some(done);
                break;
            }
            Job::Call {
                call,
                reply,
                queued,
            } => {
                let started = Instant::now();
                shared
                    .metrics
                    .record("queue.wait", started.saturating_duration_since(queued));
                let current = doc.info();
                if call.mutating
                    && let Some(expected) = call.args.get("generation").and_then(Value::as_u64)
                    && expected != current.generation
                {
                    let err = Error::new(
                        ErrorCode::StaleGeneration,
                        "The project was restored since you read it. Read it again before writing.",
                    )
                    .with_details(json!({ "currentGeneration": current.generation }));
                    let _ = reply.send(Reply::Done(Err(err)));
                    continue;
                }
                let outcome = catch_unwind(AssertUnwindSafe(|| doc.call(&call)));
                let elapsed = started.elapsed();
                shared.metrics.record(
                    if call.mutating {
                        "engine.write"
                    } else {
                        "engine.read"
                    },
                    elapsed,
                );
                let outcome = match outcome {
                    Ok(outcome) => outcome,
                    Err(_) => {
                        panicked = true;
                        tracing::error!(tool = %call.tool, "the document engine panicked; closing the project");
                        let _ = reply.send(Reply::Done(Err(Error::internal(
                            "The document engine failed while handling this call. The project was closed; nothing after the last saved change was kept.",
                        ))));
                        break;
                    }
                };
                let info = doc.info();
                *lock(&shared.info) = info.clone();
                shared.memory.store(doc.memory_bytes(), Ordering::Relaxed);
                shared.touch();
                match outcome {
                    Ok(outcome) => {
                        // The caller hears first. Viewers are told afterwards and can never delay it.
                        let _ = reply.send(Reply::Done(Ok(outcome.value)));
                        if outcome.patches.is_empty() {
                            continue;
                        }
                        let author = call.caller.to_json();
                        for patch in outcome.patches {
                            let text = json!({
                                "type": "patch",
                                "project": info.id,
                                "projectRevision": info.revision,
                                "libraryRevision": info.library_revision,
                                "generation": info.generation,
                                "scope": patch.scope,
                                "revision": patch.revision,
                                "operationId": call.operation_id,
                                "tool": call.tool,
                                "author": author,
                                "body": patch.body,
                            });
                            let notice = json!({
                                "type": "stale",
                                "project": info.id,
                                "projectRevision": info.revision,
                                "scope": patch.scope,
                                "revision": patch.revision,
                                "author": author,
                            });
                            let _ = shared.events.send(Arc::new(Event {
                                scope: Some(patch.scope),
                                skip: None,
                                text: text.to_string().into(),
                                notice: Some(notice.to_string().into()),
                            }));
                        }
                    }
                    Err(err) => {
                        let _ = reply.send(Reply::Done(Err(err)));
                    }
                }
            }
        }
    }

    shared.closed.store(true, Ordering::Release);
    jobs.close();
    if !panicked && let Err(err) = doc.close() {
        tracing::warn!(error = %err.message, "closing a project failed");
    }
    if let Some(done) = closing {
        let _ = done.send(());
    }
    // Anything still queued goes back to the registry, which reopens the project.
    while let Ok(job) = jobs.try_recv() {
        match job {
            Job::Call { call, reply, .. } => {
                let _ = reply.send(Reply::Closed(call));
            }
            Job::Close { done } => {
                let _ = done.send(());
            }
        }
    }
}

/// Checks a project file name: a plain `.delight` name inside the projects folder.
pub fn file_name(input: &str) -> Result<String> {
    let name = input.trim();
    let bad = name.len() <= EXTENSION.len()
        || name.len() > MAX_FILE_NAME
        || !name.ends_with(EXTENSION)
        || name.starts_with('.')
        || name.ends_with(' ')
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        });
    if bad {
        return Err(Error::invalid(format!(
            "\"{}\" isn't a project file name. Use a plain name ending in {EXTENSION}, with no folders.",
            name.chars().take(80).collect::<String>()
        )));
    }
    Ok(name.to_string())
}

/// Turns a project name into a file name stem.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 60 {
            break;
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "untitled".into()
    } else {
        out
    }
}

#[derive(Default)]
struct Slot {
    cell: OnceCell<Arc<Handle>>,
}

enum Start {
    Open,
    Create(String),
}

pub struct Registry {
    engine: Arc<dyn Engine>,
    dir: PathBuf,
    limits: Limits,
    metrics: Arc<Metrics>,
    open: Mutex<HashMap<String, Arc<Slot>>>,
    ids: Mutex<HashMap<String, String>>,
    file_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl Registry {
    pub fn new(
        engine: Arc<dyn Engine>,
        dir: PathBuf,
        limits: Limits,
        metrics: Arc<Metrics>,
    ) -> Self {
        Self {
            engine,
            dir,
            limits,
            metrics,
            open: Mutex::new(HashMap::new()),
            ids: Mutex::new(HashMap::new()),
            file_locks: Mutex::new(HashMap::new()),
        }
    }

    pub fn engine_name(&self) -> &'static str {
        self.engine.name()
    }

    pub fn durable(&self) -> bool {
        self.engine.durable()
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn open_handles(&self) -> Vec<Arc<Handle>> {
        let open = lock(&self.open);
        open.values()
            .filter_map(|slot| slot.cell.get().cloned())
            .filter(|h| !h.is_closed())
            .collect()
    }

    pub fn memory_bytes(&self) -> usize {
        self.open_handles().iter().map(|h| h.memory_bytes()).sum()
    }

    /// Lists the project files in the folder, with details for those it knows.
    pub async fn list(self: &Arc<Self>) -> Result<Vec<Value>> {
        let this = self.clone();
        let open: HashMap<String, ProjectInfo> = self
            .open_handles()
            .into_iter()
            .map(|h| (h.file.clone(), h.info()))
            .collect();
        let listed = tokio::task::spawn_blocking(move || -> Result<Vec<Value>> {
            let entries = match std::fs::read_dir(&this.dir) {
                Ok(entries) => entries,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(err) => return Err(Error::io(err, "The projects folder")),
            };
            let mut out = Vec::new();
            for entry in entries.flatten() {
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                if file_name(&name).is_err() {
                    continue;
                }
                let Ok(meta) = entry.path().symlink_metadata() else {
                    continue;
                };
                if !meta.is_file() {
                    continue;
                }
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64);
                let info = open
                    .get(&name)
                    .cloned()
                    .or_else(|| this.engine.peek(&entry.path()));
                if let Some(info) = &info {
                    lock(&this.ids).insert(info.id.clone(), name.clone());
                }
                out.push(json!({
                    "file": name,
                    "id": info.as_ref().map(|i| i.id.clone()),
                    "name": info.as_ref().map_or_else(
                        || name.trim_end_matches(EXTENSION).to_string(),
                        |i| i.name.clone(),
                    ),
                    "open": open.contains_key(&name),
                    "revision": open.get(&name).map(|i| i.revision),
                    "bytes": meta.len(),
                    "modifiedAt": modified,
                }));
            }
            out.sort_by_key(|entry| std::cmp::Reverse(entry["modifiedAt"].as_u64()));
            Ok(out)
        })
        .await
        .map_err(|_| Error::internal("Listing projects failed."))??;
        Ok(listed)
    }

    /// Finds an open or closed project by file name or ID and opens it.
    pub async fn resolve(self: &Arc<Self>, project: &str) -> Result<Arc<Handle>> {
        let project = project.trim();
        if project.ends_with(EXTENSION) {
            return self.open(project).await;
        }
        let known = lock(&self.ids).get(project).cloned();
        if let Some(file) = known {
            return self.open(&file).await;
        }
        // Not seen yet in this run: look through the folder once.
        for entry in self.list().await? {
            if entry["id"].as_str() == Some(project)
                && let Some(file) = entry["file"].as_str()
            {
                return self.open(file).await;
            }
        }
        Err(Error::new(
            ErrorCode::ProjectNotFound,
            format!("No project has the ID or file name \"{}\".", project.chars().take(80).collect::<String>()),
        )
        .with_details(json!({ "nextStep": "Call the project tool with action \"list\" to see the projects." })))
    }

    /// Opens a project file, or returns it if it's already open.
    pub async fn open(self: &Arc<Self>, file: &str) -> Result<Arc<Handle>> {
        let file = file_name(file)?;
        for _ in 0..3 {
            let slot = lock(&self.open).entry(file.clone()).or_default().clone();
            let result = slot
                .cell
                .get_or_try_init(|| self.start(file.clone(), Start::Open))
                .await
                .cloned();
            match result {
                Ok(handle) if !handle.is_closed() => {
                    handle.touch();
                    return Ok(handle);
                }
                Ok(_) => self.forget(&file, &slot),
                Err(err) => {
                    self.forget(&file, &slot);
                    return Err(err);
                }
            }
        }
        Err(Error::new(
            ErrorCode::Unavailable,
            "The project is reopening. Try again.",
        )
        .retry_after(100))
    }

    /// Creates a new project file named after `name` and opens it.
    pub async fn create(self: &Arc<Self>, name: &str, file: Option<&str>) -> Result<Arc<Handle>> {
        let name = crate::util::clean_label(name, 120);
        let name = if name.is_empty() {
            "Untitled".to_string()
        } else {
            name
        };
        std::fs::create_dir_all(&self.dir).map_err(|e| Error::io(e, "The projects folder"))?;
        let file = match file {
            Some(file) => file_name(file)?,
            None => {
                let stem = slug(&name);
                let mut candidate = format!("{stem}{EXTENSION}");
                let mut n = 2;
                while self.dir.join(&candidate).symlink_metadata().is_ok()
                    || lock(&self.open).contains_key(&candidate)
                {
                    candidate = format!("{stem}-{n}{EXTENSION}");
                    n += 1;
                    if n > 10_000 {
                        return Err(Error::new(
                            ErrorCode::Conflict,
                            "Too many projects share this name.",
                        ));
                    }
                }
                candidate
            }
        };
        let slot = {
            let mut open = lock(&self.open);
            if open.contains_key(&file) {
                return Err(Error::new(
                    ErrorCode::Conflict,
                    format!("{file} already exists."),
                ));
            }
            let slot = Arc::new(Slot::default());
            open.insert(file.clone(), slot.clone());
            slot
        };
        let result = slot
            .cell
            .get_or_try_init(|| self.start(file.clone(), Start::Create(name)))
            .await
            .cloned();
        if result.is_err() {
            self.forget(&file, &slot);
        }
        result
    }

    fn forget(&self, file: &str, slot: &Arc<Slot>) {
        let mut open = lock(&self.open);
        if open.get(file).is_some_and(|s| Arc::ptr_eq(s, slot)) {
            open.remove(file);
        }
    }

    async fn start(self: &Arc<Self>, file: String, start: Start) -> Result<Arc<Handle>> {
        let path = self.dir.join(&file);
        if let Start::Open = start {
            match path.symlink_metadata() {
                Ok(meta) if meta.file_type().is_symlink() => {
                    return Err(Error::new(
                        ErrorCode::Forbidden,
                        "Delight doesn't open project files that are links to other places.",
                    ));
                }
                Ok(meta) if !meta.is_file() => {
                    return Err(Error::invalid(format!("{file} isn't a file.")));
                }
                Ok(_) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err(Error::new(
                        ErrorCode::ProjectNotFound,
                        format!("There's no project file named {file}."),
                    ));
                }
                Err(err) => return Err(Error::io(err, "The project file")),
            }
        }

        let file_lock = lock(&self.file_locks)
            .entry(file.clone())
            .or_default()
            .clone();
        let (events, _) = broadcast::channel(self.limits.event_buffer.max(16));
        let shared = Arc::new(Shared {
            info: Mutex::new(ProjectInfo::default()),
            events,
            last_used: AtomicU64::new(now_millis()),
            memory: AtomicUsize::new(0),
            closed: AtomicBool::new(false),
            in_flight: Mutex::new(HashMap::new()),
            presence: Mutex::new(HashMap::new()),
            metrics: self.metrics.clone(),
        });
        let (jobs, queue) = mpsc::channel(self.limits.queue_depth.max(1));
        let (ready, opened) = oneshot::channel::<Result<()>>();
        let engine = self.engine.clone();
        let worker_shared = shared.clone();
        let worker_path = path.clone();
        let _worker = std::thread::Builder::new()
            .name("delight-project".into())
            .spawn(move || {
                // Held for the worker's life, so a reopen waits until the old worker let go.
                let _file = lock(&file_lock);
                let doc = match start {
                    Start::Open => engine.open(&worker_path),
                    Start::Create(name) => engine.create(&worker_path, &name),
                };
                let doc = match doc {
                    Ok(doc) => doc,
                    Err(err) => {
                        let _ = ready.send(Err(err));
                        return;
                    }
                };
                *lock(&worker_shared.info) = doc.info();
                worker_shared
                    .memory
                    .store(doc.memory_bytes(), Ordering::Relaxed);
                if ready.send(Ok(())).is_err() {
                    let _ = doc.close();
                    return;
                }
                run_worker(doc, queue, worker_shared);
            })
            .map_err(|e| Error::internal(format!("Couldn't start a project worker: {e}")))?;
        opened
            .await
            .map_err(|_| Error::internal("The project worker stopped while opening."))??;
        let handle = Arc::new(Handle {
            file: file.clone(),
            path,
            jobs,
            shared,
            per_caller: self.limits.per_caller_queue.max(1),
        });
        lock(&self.ids).insert(handle.id(), file);
        Ok(handle)
    }

    /// Runs a call on a project, reopening it once if it closed in between.
    pub async fn call(self: &Arc<Self>, handle: Arc<Handle>, call: Call) -> Result<Value> {
        let mut handle = handle;
        let mut call = Box::new(call);
        for attempt in 0..3 {
            if attempt > 0 || handle.is_closed() {
                handle = self.open(&handle.file).await?;
            }
            match handle.submit(call).await? {
                Submitted::Done(result) => return result,
                Submitted::Closed(back) => call = back,
            }
        }
        Err(Error::new(
            ErrorCode::Unavailable,
            "The project kept closing. Try again.",
        )
        .retry_after(200))
    }

    /// Closes idle projects, then the least recently used ones while over the limits.
    /// Projects someone is viewing stay open.
    pub fn reap(&self) -> usize {
        let now = now_millis();
        let idle_ms = self.limits.idle_timeout.as_millis() as u64;
        let mut handles = self.open_handles();
        for handle in &handles {
            handle.sweep_presence();
        }
        handles.sort_by_key(|h| h.shared.last_used.load(Ordering::Relaxed));
        let mut count = handles.len();
        let mut memory: usize = handles.iter().map(|h| h.memory_bytes()).sum();
        let mut closed = 0;
        for handle in handles {
            let busy = handle.viewers() > 0 || !lock(&handle.shared.in_flight).is_empty();
            if busy {
                continue;
            }
            let idle = now.saturating_sub(handle.shared.last_used.load(Ordering::Relaxed))
                >= idle_ms
                && !handle.has_presence();
            let over =
                count > self.limits.max_open_projects || memory > self.limits.cache_budget_bytes;
            if idle || over {
                self.evict(&handle);
                count -= 1;
                memory = memory.saturating_sub(handle.memory_bytes());
                closed += 1;
            }
        }
        closed
    }

    fn evict(&self, handle: &Arc<Handle>) {
        {
            let mut open = lock(&self.open);
            if open
                .get(&handle.file)
                .and_then(|s| s.cell.get())
                .is_some_and(|h| Arc::ptr_eq(h, handle))
            {
                open.remove(&handle.file);
            }
        }
        let _ = handle.close();
        tracing::debug!(file = %handle.file, "closed an idle project");
    }

    /// Closes every project and waits for each to flush.
    pub async fn shutdown(&self) {
        let handles = self.open_handles();
        lock(&self.open).clear();
        let mut waits = Vec::with_capacity(handles.len());
        for handle in &handles {
            if let Ok(Some(wait)) =
                tokio::time::timeout(Duration::from_secs(10), handle.close_queued()).await
            {
                waits.push(wait);
            }
        }
        for wait in waits {
            let _ = tokio::time::timeout(Duration::from_secs(10), wait).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_file_names() {
        assert!(file_name("home.delight").is_ok());
        assert!(file_name("My Site v2.delight").is_ok());
        for bad in [
            "",
            ".delight",
            ".hidden.delight",
            "../x.delight",
            "a/b.delight",
            "a\\b.delight",
            "notes.txt",
            "c:x.delight",
            "x\n.delight",
        ] {
            assert!(file_name(bad).is_err(), "{bad:?} should be refused");
        }
        assert!(file_name(&format!("{}.delight", "a".repeat(200))).is_err());
    }

    #[test]
    fn slugs_names() {
        assert_eq!(slug("Marketing Site"), "marketing-site");
        assert_eq!(slug("  ¿Qué? "), "qu");
        assert_eq!(slug("!!!"), "untitled");
    }
}
