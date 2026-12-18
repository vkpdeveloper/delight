//! The render queue.
//!
//! Every render is one artboard at one width, mode selection and state.
//! The queue:
//!
//! - **dedupes**: renders of the same content under the same conditions
//!   share one run and, once done, one cached result;
//! - **cancels superseded work**: a background render (the visual check
//!   after a write) is dropped before it starts when a newer revision of
//!   the same artboard is queued under the same conditions;
//! - **prefers a connected viewer**: a person's open editor renders with its
//!   own trusted preview, offscreen, so their camera never moves. Renders
//!   that want a screenshot go to headless Chromium when it is configured,
//!   because only the browser can capture one;
//! - **falls back honestly**: with no viewer and no Chromium a render is
//!   `unavailable` with reason `render_unavailable`, never `passed`;
//! - **shuts an idle browser**: Chromium starts on the first render that
//!   needs it and stops after a quiet spell.

use crate::analyze::{AnalysisInput, analyze};
use crate::chromium::{Browser, VIEWPORT_HEIGHT};
use crate::report::{PageAnswer, PageReport, RenderPayload, Viewport};
use crate::store::{Recent, Screenshots};
use crate::time::now_rfc3339;
use base64::Engine as _;
use delight_protocol::mcp::{InspectCheck, LayoutBox, ModeSelection, RenderResult};
use delight_protocol::{
    Artboard, ArtboardId, CheckNotRun, CheckStatus, Issue, Library, Node, NodeId, Policy,
    ProjectId, Revision,
};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use tokio::sync::{Notify, oneshot};

/// The reason every render reports when nothing could draw it.
pub const RENDER_UNAVAILABLE: &str = "render_unavailable";

/// Every check, in the order the contracts list them.
pub const ALL_CHECKS: [InspectCheck; 5] = [
    InspectCheck::Screenshot,
    InspectCheck::Layout,
    InspectCheck::Overflow,
    InspectCheck::Contrast,
    InspectCheck::Accessibility,
];

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How the render queue runs.
#[derive(Clone, Debug)]
pub struct RenderConfig {
    /// Headless Chromium to start when no viewer can render. `None` turns
    /// headless rendering off, the default on a small host.
    pub chromium: Option<PathBuf>,
    /// The page Chromium opens: the editor's `/render` route.
    pub page_url: String,
    /// Where screenshot links point, such as `http://127.0.0.1:7410`.
    pub public_base: String,
    /// How long one headless render may take.
    pub job_timeout: Duration,
    /// How long Chromium may take to start.
    pub launch_timeout: Duration,
    /// How long a viewer may take before the queue tries elsewhere.
    pub viewer_timeout: Duration,
    /// A viewer counts as connected while it asked for work this recently.
    pub viewer_ttl: Duration,
    /// Chromium stops after this long without a render.
    pub idle_shutdown: Duration,
    /// Renders running or waiting at once.
    pub max_running: usize,
    /// Finished renders kept for reuse.
    pub cache_entries: usize,
    /// Bytes of screenshots kept.
    pub screenshot_bytes: usize,
    /// Render records kept.
    pub max_records: usize,
}

impl RenderConfig {
    /// Defaults for a server at `base` (such as `http://127.0.0.1:7410`),
    /// with no headless browser.
    pub fn new(base: impl Into<String>) -> Self {
        let base = base.into().trim_end_matches('/').to_owned();
        Self {
            chromium: None,
            page_url: format!("{base}/render"),
            public_base: base,
            job_timeout: Duration::from_secs(30),
            launch_timeout: Duration::from_secs(20),
            viewer_timeout: Duration::from_secs(10),
            viewer_ttl: Duration::from_secs(30),
            idle_shutdown: Duration::from_secs(60),
            max_running: 64,
            cache_entries: 256,
            screenshot_bytes: 64 << 20,
            max_records: 500,
        }
    }

    /// Reads `DELIGHT_CHROMIUM`: a path to Chromium turns headless
    /// rendering on; unset, empty or `off` leaves it off.
    pub fn with_env(mut self, get: impl Fn(&str) -> Option<String>) -> Self {
        self.chromium = get("DELIGHT_CHROMIUM")
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty() && !value.eq_ignore_ascii_case("off"))
            .map(PathBuf::from);
        self
    }
}

/// Whether a caller waits for the render.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Priority {
    /// Someone is waiting, such as an `inspect` call.
    Foreground,
    /// The visual check after a write; a newer revision supersedes it.
    Background,
}

/// One render to run.
#[derive(Clone, Debug)]
pub struct RenderJob {
    pub project_id: ProjectId,
    pub artboard: Artboard,
    pub nodes: Vec<Node>,
    pub library: Library,
    pub policy: Option<Policy>,
    pub width: f64,
    /// Mode overrides on top of the artboard's own modes.
    pub modes: ModeSelection,
    pub state: Option<String>,
    /// Limit findings and layout to this node's subtree.
    pub node_id: Option<NodeId>,
    /// Empty means every check.
    pub checks: Vec<InspectCheck>,
}

impl RenderJob {
    /// The modes the render shows: the artboard's own, with the requested
    /// ones on top.
    pub fn effective_modes(&self) -> ModeSelection {
        let mut modes = self.artboard.modes.clone();
        modes.extend(self.modes.clone());
        modes
    }

    /// The checks to run, in contract order, without repeats.
    pub fn checks(&self) -> Vec<InspectCheck> {
        ALL_CHECKS
            .iter()
            .copied()
            .filter(|check| self.checks.is_empty() || self.checks.contains(check))
            .collect()
    }

    pub fn wants_screenshot(&self) -> bool {
        self.checks().contains(&InspectCheck::Screenshot)
    }

    /// The artboard and conditions, without the content.
    pub fn slot(&self) -> String {
        let modes = serde_json::to_string(&self.effective_modes()).unwrap_or_default();
        let checks = serde_json::to_string(&self.checks()).unwrap_or_default();
        format!(
            "{}/{}/{}/{modes}/{}/{}/{checks}",
            self.project_id,
            self.artboard.id,
            self.width,
            self.state.as_deref().unwrap_or(""),
            self.node_id.as_ref().map(NodeId::as_str).unwrap_or(""),
        )
    }

    /// A hash of everything the render draws and checks against.
    pub fn fingerprint(&self) -> u64 {
        let content =
            serde_json::to_string(&(&self.artboard, &self.nodes, &self.library, &self.policy))
                .unwrap_or_default();
        let mut hasher = DefaultHasher::new();
        content.hash(&mut hasher);
        hasher.finish()
    }

    /// Two jobs with the same key render the same thing.
    pub fn key(&self) -> String {
        format!("{}#{:016x}", self.slot(), self.fingerprint())
    }

    fn payload(&self, job_id: &str) -> RenderPayload {
        RenderPayload {
            job_id: job_id.to_owned(),
            project_id: self.project_id.clone(),
            artboard: self.artboard.clone(),
            nodes: self.nodes.clone(),
            library: self.library.clone(),
            width: self.width,
            modes: self.modes.clone(),
            state: self.state.clone(),
            node_id: self.node_id.clone(),
            checks: self.checks(),
            screenshot: false,
        }
    }
}

/// What drew a render.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Renderer {
    /// A person's open editor.
    Viewer,
    /// Headless Chromium on the server.
    Headless,
    /// Nothing could.
    None,
}

/// The conditions one render was drawn under, kept for review.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderRecord {
    pub id: String,
    pub project_id: ProjectId,
    pub artboard_id: ArtboardId,
    /// The artboard revision drawn.
    pub revision: Revision,
    pub library_revision: Revision,
    pub width: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub viewport: Option<Viewport>,
    /// The modes shown, the artboard's own with overrides on top.
    pub modes: ModeSelection,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    /// The font families the text used, marked `(generic)` or
    /// `(not loaded)` when no web font drew it.
    pub font_set: Vec<String>,
    pub renderer: Renderer,
    pub result: CheckStatus,
    pub screenshot: bool,
    pub rendered_at: String,
    pub millis: u64,
}

/// A finished render.
#[derive(Clone, Debug, PartialEq)]
pub struct RenderOutcome {
    pub result: CheckStatus,
    pub layout: Vec<LayoutBox>,
    pub issues: Vec<Issue>,
    pub screenshot_url: Option<String>,
    pub record: RenderRecord,
}

impl RenderOutcome {
    /// The contract's view of this render, echoing the requested modes.
    pub fn to_render_result(&self, modes: ModeSelection) -> RenderResult {
        RenderResult {
            width: self.record.width,
            modes,
            state: self.record.state.clone(),
            result: self.result.clone(),
            screenshot_url: self.screenshot_url.clone(),
            layout: self.layout.clone(),
            issues: self.issues.clone(),
        }
    }
}

/// What the queue is doing, for the runtime page.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderStatus {
    pub headless: bool,
    pub browser_running: bool,
    pub viewers: usize,
    pub running: usize,
    pub cached: usize,
    pub screenshot_bytes: usize,
}

struct Running {
    waiters: Vec<oneshot::Sender<RenderOutcome>>,
    foreground: bool,
}

struct ViewerTask {
    job_id: String,
    project_id: ProjectId,
    payload: Arc<RenderPayload>,
    reply: oneshot::Sender<PageAnswer>,
}

struct Viewer {
    projects: BTreeSet<ProjectId>,
    last_seen: Instant,
}

struct State {
    cache: Recent<String, RenderOutcome>,
    running: HashMap<String, Running>,
    /// The newest background key per slot.
    slots: HashMap<String, String>,
    viewers: HashMap<String, Viewer>,
    viewer_queue: VecDeque<ViewerTask>,
    viewer_waiting: HashMap<String, oneshot::Sender<PageAnswer>>,
}

struct Inner {
    config: RenderConfig,
    state: Mutex<State>,
    viewer_ready: Notify,
    browser: tokio::sync::Mutex<Option<Browser>>,
    browser_running: Mutex<bool>,
    last_used: Mutex<Instant>,
    reaper: Mutex<bool>,
    screenshots: Mutex<Screenshots>,
    records: Mutex<VecDeque<RenderRecord>>,
}

/// The render queue. Cheap to clone; clones share everything.
#[derive(Clone)]
pub struct RenderService {
    inner: Arc<Inner>,
}

impl std::fmt::Debug for RenderService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RenderService")
            .field("config", &self.inner.config)
            .finish_non_exhaustive()
    }
}

fn job_id() -> String {
    format!("rnd_{}", delight_protocol::new_id_body())
}

impl RenderService {
    pub fn new(config: RenderConfig) -> Self {
        Self {
            inner: Arc::new(Inner {
                state: Mutex::new(State {
                    cache: Recent::new(config.cache_entries),
                    running: HashMap::new(),
                    slots: HashMap::new(),
                    viewers: HashMap::new(),
                    viewer_queue: VecDeque::new(),
                    viewer_waiting: HashMap::new(),
                }),
                screenshots: Mutex::new(Screenshots::new(config.screenshot_bytes)),
                config,
                viewer_ready: Notify::new(),
                browser: tokio::sync::Mutex::new(None),
                browser_running: Mutex::new(false),
                last_used: Mutex::new(Instant::now()),
                reaper: Mutex::new(false),
                records: Mutex::new(VecDeque::new()),
            }),
        }
    }

    pub fn config(&self) -> &RenderConfig {
        &self.inner.config
    }

    /// Whether a viewer of `project` asked for work recently.
    pub fn viewer_connected(&self, project: &ProjectId) -> bool {
        let ttl = self.inner.config.viewer_ttl;
        lock(&self.inner.state)
            .viewers
            .values()
            .any(|viewer| viewer.last_seen.elapsed() <= ttl && viewer.projects.contains(project))
    }

    /// Whether anything could render `project` now.
    pub fn can_render(&self, project: &ProjectId) -> bool {
        self.inner.config.chromium.is_some() || self.viewer_connected(project)
    }

    /// Renders `job`, sharing the run with identical renders and reusing a
    /// finished one.
    pub async fn render(&self, job: RenderJob, priority: Priority) -> RenderOutcome {
        let key = job.key();
        let (reply, answer) = oneshot::channel();
        let start = {
            let mut state = lock(&self.inner.state);
            if let Some(done) = state.cache.get(&key) {
                return done;
            }
            if priority == Priority::Background {
                state.slots.insert(job.slot(), key.clone());
            }
            let full = state.running.len() >= self.inner.config.max_running;
            if let Some(running) = state.running.get_mut(&key) {
                running.waiters.push(reply);
                running.foreground |= priority == Priority::Foreground;
                false
            } else if full {
                drop(state);
                return self.unavailable(
                    &job,
                    format!("{RENDER_UNAVAILABLE}: the render queue is full; try again shortly"),
                    false,
                );
            } else {
                state.running.insert(
                    key.clone(),
                    Running {
                        waiters: vec![reply],
                        foreground: priority == Priority::Foreground,
                    },
                );
                true
            }
        };
        let fallback = self.unavailable(
            &job,
            format!("{RENDER_UNAVAILABLE}: the render stopped unexpectedly"),
            false,
        );
        if start {
            let service = self.clone();
            tokio::spawn(async move { service.run(key, job).await });
        }
        answer.await.unwrap_or(fallback)
    }

    /// Queues the visual check after a write; nobody waits for it.
    pub fn render_in_background(&self, job: RenderJob) {
        let service = self.clone();
        tokio::spawn(async move {
            service.render(job, Priority::Background).await;
        });
    }

    /// Whether a background render has been overtaken by a newer revision.
    fn superseded(&self, key: &str, slot: &str) -> bool {
        let state = lock(&self.inner.state);
        let foreground = state.running.get(key).is_some_and(|run| run.foreground);
        !foreground && state.slots.get(slot).is_some_and(|newest| newest != key)
    }

    async fn run(&self, key: String, job: RenderJob) {
        let slot = job.slot();
        let outcome = self.execute(&key, &slot, &job).await;
        let waiters = {
            let mut state = lock(&self.inner.state);
            if outcome.record.renderer != Renderer::None {
                state.cache.insert(key.clone(), outcome.clone());
            }
            if state.slots.get(&slot) == Some(&key) {
                state.slots.remove(&slot);
            }
            state
                .running
                .remove(&key)
                .map(|run| run.waiters)
                .unwrap_or_default()
        };
        for waiter in waiters {
            let _ = waiter.send(outcome.clone());
        }
    }

    async fn execute(&self, key: &str, slot: &str, job: &RenderJob) -> RenderOutcome {
        let started = Instant::now();
        let id = job_id();
        let payload = Arc::new(job.payload(&id));
        let headless = self.inner.config.chromium.clone();
        let screenshot = job.wants_screenshot();
        let mut tried: Vec<String> = Vec::new();

        let viewer_first = !(screenshot && headless.is_some());
        if viewer_first && self.viewer_connected(&job.project_id) {
            if self.superseded(key, slot) {
                return self.superseded_outcome(job);
            }
            match self.via_viewer(&job.project_id, payload.clone()).await {
                Ok(report) => return self.finish(job, report, None, Renderer::Viewer, started),
                Err(reason) => {
                    tracing::debug!(%reason, "a viewer couldn't render; trying elsewhere");
                    tried.push(format!("viewer: {reason}"));
                }
            }
        }
        if let Some(path) = headless {
            if self.superseded(key, slot) {
                return self.superseded_outcome(job);
            }
            match self.via_headless(&path, &payload, screenshot).await {
                Ok((report, png)) => {
                    return self.finish(job, report, png, Renderer::Headless, started);
                }
                Err(reason) => {
                    tracing::warn!(%reason, "headless render failed");
                    tried.push(format!("headless Chromium: {reason}"));
                }
            }
            if !viewer_first && self.viewer_connected(&job.project_id) {
                match self.via_viewer(&job.project_id, payload).await {
                    Ok(report) => {
                        return self.finish(job, report, None, Renderer::Viewer, started);
                    }
                    Err(reason) => tried.push(format!("viewer: {reason}")),
                }
            }
        }
        let reason = if tried.is_empty() {
            RENDER_UNAVAILABLE.to_owned()
        } else {
            format!("{RENDER_UNAVAILABLE}: {}", tried.join("; "))
        };
        self.unavailable(job, reason, true)
    }

    async fn via_viewer(
        &self,
        project: &ProjectId,
        payload: Arc<RenderPayload>,
    ) -> Result<PageReport, String> {
        let (reply, answer) = oneshot::channel();
        let job_id = payload.job_id.clone();
        lock(&self.inner.state).viewer_queue.push_back(ViewerTask {
            job_id: job_id.clone(),
            project_id: project.clone(),
            payload,
            reply,
        });
        self.inner.viewer_ready.notify_waiters();
        let outcome = tokio::time::timeout(self.inner.config.viewer_timeout, answer).await;
        {
            let mut state = lock(&self.inner.state);
            state.viewer_queue.retain(|task| task.job_id != job_id);
            state.viewer_waiting.remove(&job_id);
        }
        match outcome {
            Ok(Ok(PageAnswer::Rendered(report))) => Ok(*report),
            Ok(Ok(PageAnswer::Failed { reason })) => Err(reason),
            Ok(Err(_)) => Err("the viewer left".into()),
            Err(_) => Err("no viewer answered in time".into()),
        }
    }

    /// A viewer asks for work on `projects`, waiting up to `wait`. Returns
    /// the next render for one of them, if one comes.
    pub async fn next_viewer_job(
        &self,
        worker: &str,
        projects: BTreeSet<ProjectId>,
        wait: Duration,
    ) -> Option<RenderPayload> {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let notified = self.inner.viewer_ready.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            {
                let mut state = lock(&self.inner.state);
                state.viewers.insert(
                    worker.to_owned(),
                    Viewer {
                        projects: projects.clone(),
                        last_seen: Instant::now(),
                    },
                );
                if let Some(at) = state
                    .viewer_queue
                    .iter()
                    .position(|task| projects.contains(&task.project_id))
                    && let Some(task) = state.viewer_queue.remove(at)
                {
                    state.viewer_waiting.insert(task.job_id.clone(), task.reply);
                    return Some((*task.payload).clone());
                }
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                return None;
            }
        }
    }

    /// A viewer stops rendering, such as when its tab hides or closes.
    pub fn viewer_left(&self, worker: &str) {
        lock(&self.inner.state).viewers.remove(worker);
    }

    /// A viewer's answer to the render `job_id`. False when nobody waits
    /// for it any more.
    pub fn complete_viewer_job(&self, job_id: &str, answer: PageAnswer) -> bool {
        let waiting = lock(&self.inner.state).viewer_waiting.remove(job_id);
        match waiting {
            Some(reply) => reply.send(answer).is_ok(),
            None => false,
        }
    }

    async fn via_headless(
        &self,
        path: &std::path::Path,
        payload: &RenderPayload,
        capture: bool,
    ) -> Result<(PageReport, Option<Vec<u8>>), String> {
        let mut guard = self.inner.browser.lock().await;
        *lock(&self.inner.last_used) = Instant::now();
        if let Some(browser) = guard.as_mut()
            && !browser.alive()
        {
            *guard = None;
        }
        if guard.is_none() {
            let browser = Browser::launch(path, self.inner.config.launch_timeout).await?;
            *guard = Some(browser);
            *lock(&self.inner.browser_running) = true;
            self.spawn_reaper();
        }
        let Some(browser) = guard.as_ref() else {
            return Err("Chromium isn't running".into());
        };
        let rendered = tokio::time::timeout(
            self.inner.config.job_timeout,
            browser.render(&self.inner.config.page_url, payload, capture),
        )
        .await;
        *lock(&self.inner.last_used) = Instant::now();
        let failure = match rendered {
            Ok(Ok((PageAnswer::Rendered(report), png))) => return Ok((*report, png)),
            Ok(Ok((PageAnswer::Failed { reason }, _))) => return Err(reason),
            Ok(Err(reason)) => reason,
            Err(_) => "the render took too long".to_owned(),
        };
        // The browser may be wedged; start a fresh one next time.
        if let Some(browser) = guard.take() {
            browser.close().await;
        }
        *lock(&self.inner.browser_running) = false;
        Err(failure)
    }

    fn spawn_reaper(&self) {
        {
            let mut running = lock(&self.inner.reaper);
            if *running {
                return;
            }
            *running = true;
        }
        let weak: Weak<Inner> = Arc::downgrade(&self.inner);
        let idle = self.inner.config.idle_shutdown;
        tokio::spawn(async move {
            loop {
                tokio::time::sleep((idle / 4).max(Duration::from_millis(250))).await;
                let Some(inner) = weak.upgrade() else {
                    return;
                };
                if lock(&inner.last_used).elapsed() < idle {
                    continue;
                }
                let Ok(mut guard) = inner.browser.try_lock() else {
                    continue;
                };
                let browser = guard.take();
                // Taken out of service now, even if it is slow to exit.
                *lock(&inner.browser_running) = false;
                *lock(&inner.reaper) = false;
                drop(guard);
                if let Some(browser) = browser {
                    tracing::debug!("stopping idle headless Chromium");
                    browser.close().await;
                }
                return;
            }
        });
    }

    fn finish(
        &self,
        job: &RenderJob,
        report: PageReport,
        png: Option<Vec<u8>>,
        renderer: Renderer,
        started: Instant,
    ) -> RenderOutcome {
        let created_at = now_rfc3339();
        let modes = job.effective_modes();
        let checks = job.checks();
        let analysis = analyze(
            &AnalysisInput {
                project_id: &job.project_id,
                artboard: &job.artboard,
                nodes: &job.nodes,
                policy: job.policy.as_ref(),
                width: job.width,
                modes: &modes,
                state: job.state.as_deref(),
                scope: job.node_id.as_ref(),
                checks: &checks,
                created_at: &created_at,
            },
            &report,
        );
        let png = png.or_else(|| report.screenshot.as_deref().and_then(decode_png_data_url));
        let screenshot_url = if job.wants_screenshot() {
            png.map(|png| {
                let id = lock(&self.inner.screenshots).insert(png);
                format!(
                    "{}/api/render/screenshots/{id}.png",
                    self.inner.config.public_base
                )
            })
        } else {
            None
        };
        let record = RenderRecord {
            id: job_id(),
            project_id: job.project_id.clone(),
            artboard_id: job.artboard.id.clone(),
            revision: job.artboard.revision,
            library_revision: job.library.revision,
            width: job.width,
            viewport: Some(report.viewport),
            modes,
            state: job.state.clone(),
            font_set: report.fonts.clone(),
            renderer,
            result: analysis.result.clone(),
            screenshot: screenshot_url.is_some(),
            rendered_at: created_at,
            millis: started.elapsed().as_millis() as u64,
        };
        self.remember(record.clone());
        RenderOutcome {
            result: analysis.result,
            layout: analysis.layout,
            issues: analysis.issues,
            screenshot_url,
            record,
        }
    }

    fn unavailable(&self, job: &RenderJob, reason: String, remember: bool) -> RenderOutcome {
        let result = CheckStatus::Unavailable(CheckNotRun { reason });
        let record = RenderRecord {
            id: job_id(),
            project_id: job.project_id.clone(),
            artboard_id: job.artboard.id.clone(),
            revision: job.artboard.revision,
            library_revision: job.library.revision,
            width: job.width,
            viewport: None,
            modes: job.effective_modes(),
            state: job.state.clone(),
            font_set: Vec::new(),
            renderer: Renderer::None,
            result: result.clone(),
            screenshot: false,
            rendered_at: now_rfc3339(),
            millis: 0,
        };
        if remember {
            self.remember(record.clone());
        }
        RenderOutcome {
            result,
            layout: Vec::new(),
            issues: Vec::new(),
            screenshot_url: None,
            record,
        }
    }

    /// A background render a newer revision replaced before it ran. Its
    /// result is `pending`: the newer render carries the answer.
    fn superseded_outcome(&self, job: &RenderJob) -> RenderOutcome {
        let mut outcome = self.unavailable(job, String::new(), false);
        outcome.result = CheckStatus::Pending;
        outcome.record.result = CheckStatus::Pending;
        outcome
    }

    fn remember(&self, record: RenderRecord) {
        let mut records = lock(&self.inner.records);
        records.push_back(record);
        while records.len() > self.inner.config.max_records {
            records.pop_front();
        }
    }

    /// Recent render records for a project, newest last.
    pub fn records(&self, project: &ProjectId, artboard: Option<&ArtboardId>) -> Vec<RenderRecord> {
        lock(&self.inner.records)
            .iter()
            .filter(|record| &record.project_id == project)
            .filter(|record| artboard.is_none_or(|id| &record.artboard_id == id))
            .cloned()
            .collect()
    }

    /// A screenshot by the ID in its link.
    pub fn screenshot(&self, id: &str) -> Option<Arc<Vec<u8>>> {
        lock(&self.inner.screenshots).get(id)
    }

    pub fn status(&self) -> RenderStatus {
        let ttl = self.inner.config.viewer_ttl;
        let state = lock(&self.inner.state);
        RenderStatus {
            headless: self.inner.config.chromium.is_some(),
            browser_running: *lock(&self.inner.browser_running),
            viewers: state
                .viewers
                .values()
                .filter(|viewer| viewer.last_seen.elapsed() <= ttl)
                .count(),
            running: state.running.len(),
            cached: state.cache.len(),
            screenshot_bytes: lock(&self.inner.screenshots).bytes(),
        }
    }

    /// Stops the headless browser now, if it runs.
    pub async fn shutdown(&self) {
        if let Some(browser) = self.inner.browser.lock().await.take() {
            browser.close().await;
        }
        *lock(&self.inner.browser_running) = false;
    }
}

/// Decodes a `data:image/png;base64,` URL a viewer painted.
fn decode_png_data_url(url: &str) -> Option<Vec<u8>> {
    let data = url.strip_prefix("data:image/png;base64,")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .ok()?;
    bytes.starts_with(b"\x89PNG").then_some(bytes)
}

/// The viewport height a render page lays out in.
pub fn viewport_height() -> f64 {
    VIEWPORT_HEIGHT
}
