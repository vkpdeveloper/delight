//! Undo and redo stacks per actor, and the writes that walk them.
//!
//! Each owner (a person's actor, or an agent's session) has its own undo
//! and redo stack per project. Undo only ever takes back the owner's own
//! steps. Writes from a drag or from typing into one field merge into one
//! step, stacks are bounded, and a restored checkpoint clears them.

use crate::capture::{Capture, Stamp};

/// Why a write that changed too many records at once is not undoable.
pub const TOO_BIG_REFUSAL: &str = "This change touched too many layers at once to keep for \
     undo. Restore a checkpoint to go back.";
use crate::inverse::{Blocked, explain, plan};
use crate::snapshot::Source;
use crate::step::{Step, StepKind};
use delight_protocol::{
    Actor, ErrorCode, MAX_LABEL_LEN, OperationId, ProjectId, ProtocolError, WriteRequest,
    WriteResult,
};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

/// Limits of the undo service.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    /// Most steps kept on one owner's undo stack, oldest dropped first.
    pub max_steps: usize,
    /// Writes of the same fields by the same owner closer together than
    /// this merge into one step.
    pub merge_window_ms: u64,
    /// Most owners with stacks kept, least recently used dropped first.
    pub max_owners: usize,
    /// Undo or redo writes retried when someone else wrote in between.
    pub retries: usize,
    /// Most undo and redo results kept for replays by operation ID.
    pub max_receipts: usize,
    /// Most records one step keeps. A bigger write is recorded as one
    /// that can't be undone, so it doesn't hold a copy of every layer.
    pub max_step_records: usize,
    /// Most records kept across every stack. Past it, the oldest steps
    /// of any owner are dropped first.
    pub max_records: usize,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            max_steps: 100,
            merge_window_ms: 1_000,
            max_owners: 256,
            retries: 2,
            max_receipts: 1_024,
            max_step_records: 2_000,
            max_records: 20_000,
        }
    }
}

/// Where the service gets the time from.
pub trait Clock: Send + Sync {
    /// Milliseconds since the Unix epoch.
    fn now_ms(&self) -> u64;
}

/// The system clock.
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0)
    }
}

/// What undo or redo would act on next, for showing it.
#[derive(Clone, Debug, PartialEq)]
pub struct StepInfo {
    /// The newest write the step covers.
    pub operation_id: OperationId,
    /// The original write's label.
    pub label: Option<String>,
    /// Who made the step.
    pub actor: Actor,
    pub at_ms: u64,
    pub kind: StepKind,
    /// Whether undo or redo can act on it right now.
    pub undoable: bool,
    /// Why not, when it can't.
    pub reason: Option<ProtocolError>,
}

/// The next undo and redo for one owner.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Targets {
    pub next_undo: Option<StepInfo>,
    pub next_redo: Option<StepInfo>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Direction {
    Undo,
    Redo,
}

#[derive(Debug, Default)]
struct Stacks {
    undo: VecDeque<Step>,
    redo: Vec<Step>,
    used: u64,
}

#[derive(Clone, Debug)]
struct Receipt {
    owner: String,
    direction: Direction,
    result: WriteResult,
}

#[derive(Debug, Default)]
struct State {
    stacks: HashMap<(ProjectId, String), Stacks>,
    receipts: HashMap<(ProjectId, OperationId), Receipt>,
    receipt_order: VecDeque<(ProjectId, OperationId)>,
    next_id: u64,
    tick: u64,
}

/// Undo and redo per owner, for every project.
pub struct UndoService {
    config: Config,
    clock: Arc<dyn Clock>,
    state: Mutex<State>,
}

impl Default for UndoService {
    fn default() -> Self {
        Self::new(Config::default())
    }
}

impl std::fmt::Debug for UndoService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UndoService")
            .field("config", &self.config)
            .finish_non_exhaustive()
    }
}

impl UndoService {
    pub fn new(config: Config) -> Self {
        Self::with_clock(config, Arc::new(SystemClock))
    }

    pub fn with_clock(config: Config, clock: Arc<dyn Clock>) -> Self {
        Self {
            config,
            clock,
            state: Mutex::new(State::default()),
        }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn next_id(&self) -> u64 {
        let mut state = self.lock();
        state.next_id += 1;
        state.next_id
    }

    /// Reads what a write can change, right before it commits. Dry runs
    /// change nothing, so they get no capture.
    pub fn begin<S: Source + ?Sized>(&self, source: &S, request: &WriteRequest) -> Option<Capture> {
        (!request.dry_run).then(|| Capture::before(source, request))
    }

    /// Records a committed write as the owner's newest undo step. Replays
    /// and dry runs change nothing and are not recorded.
    pub fn record<S: Source + ?Sized>(
        &self,
        source: &S,
        owner: &str,
        actor: &Actor,
        capture: Capture,
        result: &WriteResult,
    ) {
        if result.replayed || result.dry_run.is_some() {
            return;
        }
        let stamp = Stamp {
            id: self.next_id(),
            kind: StepKind::Write,
            label: None,
            at_ms: self.clock.now_ms(),
        };
        let step = capture.finish(source, actor, result, stamp, self.config.max_step_records);
        self.push(owner, step);
    }

    /// Puts a step on its owner's undo stack, merging it into the newest
    /// step when it continues the same gesture. A new step clears redo.
    pub fn push(&self, owner: &str, step: Step) {
        let config = self.config.clone();
        let mut state = self.lock();
        let stacks = Self::stacks(&mut state, &config, &step.project_id, owner);
        if stacks
            .undo
            .iter()
            .chain(stacks.redo.iter())
            .any(|older| older.generation != step.generation)
        {
            stacks.undo.clear();
        }
        stacks.redo.clear();
        match stacks.undo.back_mut() {
            Some(newest) if newest.continues_with(&step, config.merge_window_ms) => {
                *newest = newest.merged_with(step);
                Self::bound_step(newest, &config);
            }
            _ => {
                let mut step = step;
                Self::bound_step(&mut step, &config);
                stacks.undo.push_back(step);
            }
        }
        while stacks.undo.len() > config.max_steps {
            stacks.undo.pop_front();
        }
        Self::bound_records(&mut state, &config);
    }

    /// Drops the records of a step that keeps more than one step may, and
    /// marks it as one that can't be undone.
    fn bound_step(step: &mut Step, config: &Config) {
        if step.touches.len() > config.max_step_records {
            step.touches = Vec::new();
            step.refused = Some(TOO_BIG_REFUSAL.to_owned());
        }
    }

    /// Drops the oldest steps, of any owner, while the stacks keep more
    /// records than `max_records`.
    fn bound_records(state: &mut State, config: &Config) {
        let mut kept: usize = state
            .stacks
            .values()
            .flat_map(|stacks| stacks.undo.iter().chain(stacks.redo.iter()))
            .map(|step| step.touches.len())
            .sum();
        while kept > config.max_records {
            let oldest = state
                .stacks
                .iter()
                .flat_map(|(key, stacks)| {
                    stacks
                        .undo
                        .iter()
                        .chain(stacks.redo.iter())
                        .map(move |step| (step.id, key))
                })
                .min_by_key(|(id, _)| *id)
                .map(|(id, key)| (id, key.clone()));
            let Some((id, key)) = oldest else {
                break;
            };
            let Some(stacks) = state.stacks.get_mut(&key) else {
                break;
            };
            let mut dropped = 0;
            stacks.undo.retain(|step| {
                let keep = step.id != id;
                if !keep {
                    dropped += step.touches.len();
                }
                keep
            });
            stacks.redo.retain(|step| {
                let keep = step.id != id;
                if !keep {
                    dropped += step.touches.len();
                }
                keep
            });
            kept -= dropped;
        }
    }

    fn stacks<'s>(
        state: &'s mut State,
        config: &Config,
        project: &ProjectId,
        owner: &str,
    ) -> &'s mut Stacks {
        state.tick += 1;
        let tick = state.tick;
        let key = (project.clone(), owner.to_owned());
        if !state.stacks.contains_key(&key) && state.stacks.len() >= config.max_owners {
            let oldest = state
                .stacks
                .iter()
                .min_by_key(|(_, stacks)| stacks.used)
                .map(|(key, _)| key.clone());
            if let Some(oldest) = oldest {
                state.stacks.remove(&oldest);
            }
        }
        let stacks = state.stacks.entry(key).or_default();
        stacks.used = tick;
        stacks
    }

    /// The owner's steps, oldest first: undo, then redo.
    pub fn steps(&self, project: &ProjectId, owner: &str) -> (Vec<Step>, Vec<Step>) {
        let state = self.lock();
        state
            .stacks
            .get(&(project.clone(), owner.to_owned()))
            .map(|stacks| (stacks.undo.iter().cloned().collect(), stacks.redo.clone()))
            .unwrap_or_default()
    }

    /// Forgets every stack of a project, after a restore or when it
    /// closes.
    pub fn clear_project(&self, project: &ProjectId) {
        let mut state = self.lock();
        state.stacks.retain(|(id, _), _| id != project);
    }

    /// Undoes the owner's newest step with one new write, made through
    /// `commit` with `operation_id`.
    pub fn undo<S, C>(
        &self,
        source: &S,
        project: &ProjectId,
        owner: &str,
        actor: &Actor,
        operation_id: &OperationId,
        commit: C,
    ) -> Result<WriteResult, ProtocolError>
    where
        S: Source + ?Sized,
        C: FnMut(&WriteRequest) -> Result<WriteResult, ProtocolError>,
    {
        self.walk(
            source,
            project,
            owner,
            actor,
            operation_id,
            commit,
            Direction::Undo,
        )
    }

    /// Redoes the owner's newest undone step with one new write.
    pub fn redo<S, C>(
        &self,
        source: &S,
        project: &ProjectId,
        owner: &str,
        actor: &Actor,
        operation_id: &OperationId,
        commit: C,
    ) -> Result<WriteResult, ProtocolError>
    where
        S: Source + ?Sized,
        C: FnMut(&WriteRequest) -> Result<WriteResult, ProtocolError>,
    {
        self.walk(
            source,
            project,
            owner,
            actor,
            operation_id,
            commit,
            Direction::Redo,
        )
    }

    fn top(&self, project: &ProjectId, owner: &str, direction: Direction) -> Option<Step> {
        let state = self.lock();
        let stacks = state.stacks.get(&(project.clone(), owner.to_owned()))?;
        match direction {
            Direction::Undo => stacks.undo.back().cloned(),
            Direction::Redo => stacks.redo.last().cloned(),
        }
    }

    fn drop_step(&self, project: &ProjectId, owner: &str, direction: Direction, id: u64) {
        let mut state = self.lock();
        if let Some(stacks) = state.stacks.get_mut(&(project.clone(), owner.to_owned())) {
            match direction {
                Direction::Undo => stacks.undo.retain(|step| step.id != id),
                Direction::Redo => stacks.redo.retain(|step| step.id != id),
            }
        }
    }

    fn replay(
        &self,
        project: &ProjectId,
        owner: &str,
        operation_id: &OperationId,
        direction: Direction,
    ) -> Option<Result<WriteResult, ProtocolError>> {
        let state = self.lock();
        let receipt = state
            .receipts
            .get(&(project.clone(), operation_id.clone()))?;
        if receipt.owner != owner || receipt.direction != direction {
            return Some(Err(ProtocolError::new(
                ErrorCode::OperationIdReused,
                format!(
                    "The operation ID {operation_id} was already used for a different request."
                ),
            )
            .with_path("operationId")
            .with_next_action("Use a new operation ID.")));
        }
        let mut result = receipt.result.clone();
        result.replayed = true;
        Some(Ok(result))
    }

    #[allow(clippy::too_many_arguments)]
    fn walk<S, C>(
        &self,
        source: &S,
        project: &ProjectId,
        owner: &str,
        actor: &Actor,
        operation_id: &OperationId,
        mut commit: C,
        direction: Direction,
    ) -> Result<WriteResult, ProtocolError>
    where
        S: Source + ?Sized,
        C: FnMut(&WriteRequest) -> Result<WriteResult, ProtocolError>,
    {
        if let Some(replayed) = self.replay(project, owner, operation_id, direction) {
            return replayed;
        }
        let mut stale = 0;
        // Steps already back the way they were are dropped on the way, so
        // the walk is bounded by the stack.
        for _ in 0..=self.config.max_steps + self.config.retries {
            let Some(step) = self.top(project, owner, direction) else {
                return Err(nothing_left(direction));
            };
            let plan = match plan(source, &step)? {
                Ok(plan) => plan,
                Err(Blocked::Generation) => {
                    self.clear_project(project);
                    return Err(explain(source, &step, &Blocked::Generation));
                }
                Err(blocked @ Blocked::Refused(_)) => {
                    self.drop_step(project, owner, direction, step.id);
                    return Err(explain(source, &step, &blocked));
                }
                Err(blocked) => return Err(explain(source, &step, &blocked)),
            };
            if plan.ops.is_empty() {
                self.drop_step(project, owner, direction, step.id);
                continue;
            }
            let request = WriteRequest {
                project_id: project.clone(),
                operation_id: operation_id.clone(),
                expect: plan.expect,
                ops: plan.ops,
                dry_run: false,
                label: Some(label_for(direction, &step)),
            };
            let capture = Capture::before(source, &request);
            let result = match commit(&request) {
                Ok(result) => result,
                Err(error)
                    if error.code == ErrorCode::StaleRevision && stale < self.config.retries =>
                {
                    stale += 1;
                    continue;
                }
                Err(error) => return Err(error),
            };
            let stamp = Stamp {
                id: self.next_id(),
                kind: match direction {
                    Direction::Undo => StepKind::Undo,
                    Direction::Redo => StepKind::Redo,
                },
                label: step.label.clone(),
                at_ms: self.clock.now_ms(),
            };
            let walked =
                capture.finish(source, actor, &result, stamp, self.config.max_step_records);
            self.settle(
                project,
                owner,
                direction,
                &step,
                walked,
                operation_id,
                &result,
            );
            return Ok(result);
        }
        Err(nothing_left(direction))
    }

    #[allow(clippy::too_many_arguments)]
    fn settle(
        &self,
        project: &ProjectId,
        owner: &str,
        direction: Direction,
        step: &Step,
        walked: Step,
        operation_id: &OperationId,
        result: &WriteResult,
    ) {
        let config = self.config.clone();
        let mut state = self.lock();
        let stacks = Self::stacks(&mut state, &config, project, owner);
        let mut walked = walked;
        Self::bound_step(&mut walked, &config);
        match direction {
            Direction::Undo => {
                stacks.undo.retain(|older| older.id != step.id);
                stacks.redo.push(walked);
                while stacks.redo.len() > config.max_steps {
                    stacks.redo.remove(0);
                }
            }
            Direction::Redo => {
                stacks.redo.retain(|older| older.id != step.id);
                stacks.undo.push_back(walked);
                while stacks.undo.len() > config.max_steps {
                    stacks.undo.pop_front();
                }
            }
        }
        Self::bound_records(&mut state, &config);
        let key = (project.clone(), operation_id.clone());
        state.receipts.insert(
            key.clone(),
            Receipt {
                owner: owner.to_owned(),
                direction,
                result: result.clone(),
            },
        );
        state.receipt_order.push_back(key);
        while state.receipt_order.len() > config.max_receipts {
            if let Some(oldest) = state.receipt_order.pop_front() {
                state.receipts.remove(&oldest);
            }
        }
    }

    /// What the owner's next undo and redo would act on, and whether they
    /// can right now.
    pub fn targets<S: Source + ?Sized>(
        &self,
        source: &S,
        project: &ProjectId,
        owner: &str,
    ) -> Targets {
        let info = |direction: Direction| {
            let step = self.top(project, owner, direction)?;
            let reason = match plan(source, &step) {
                Ok(Ok(_)) => None,
                Ok(Err(blocked)) => Some(explain(source, &step, &blocked)),
                Err(error) => Some(error),
            };
            Some(StepInfo {
                operation_id: step.last_operation_id().clone(),
                label: step.label.clone(),
                actor: step.actor.clone(),
                at_ms: step.at_ms,
                kind: step.kind,
                undoable: reason.is_none(),
                reason,
            })
        };
        Targets {
            next_undo: info(Direction::Undo),
            next_redo: info(Direction::Redo),
        }
    }
}

fn nothing_left(direction: Direction) -> ProtocolError {
    match direction {
        Direction::Undo => ProtocolError::new(ErrorCode::NotFound, "Nothing of yours to undo.")
            .with_next_action("Check `history` for your writes."),
        Direction::Redo => ProtocolError::new(ErrorCode::NotFound, "Nothing of yours to redo.")
            .with_next_action("Undo something first."),
    }
}

/// "Undo: <label>" or "Redo: <label>", cut to the longest label a write
/// takes.
fn label_for(direction: Direction, step: &Step) -> String {
    let verb = match direction {
        Direction::Undo => "Undo",
        Direction::Redo => "Redo",
    };
    let label = match &step.label {
        Some(label) => format!("{verb}: {label}"),
        None => verb.to_owned(),
    };
    truncate(&label, MAX_LABEL_LEN)
}

/// Cuts text to at most `max` bytes (and so `max` characters), ending
/// with an ellipsis when it was cut.
fn truncate(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let room = max.saturating_sub('…'.len_utf8());
    let mut out = String::new();
    for ch in text.chars() {
        if out.len() + ch.len_utf8() > room {
            break;
        }
        out.push(ch);
    }
    out.push('…');
    out
}
