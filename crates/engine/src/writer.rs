//! One project's writer: plans under a shared lock and commits under an
//! exclusive one.

use crate::engine::{Engine, Notice, Plan, Planned, WriteContext};
use crate::errors::Result;
use crate::read::{Commit, DocumentStore};
use delight_protocol::{ErrorCode, ProtocolError, WriteRequest, WriteResult};
use std::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

/// The outcome of a write that did not fail.
#[derive(Clone, Debug, PartialEq)]
pub struct WriteOutcome {
    pub result: WriteResult,
    /// What was committed, for the sync hub to fan out. `None` for a replay
    /// or a dry run.
    pub commit: Option<Commit>,
    pub notices: Vec<Notice>,
}

/// A request planned against the store as it was, waiting to commit.
#[derive(Clone, Debug)]
pub struct Prepared {
    ctx: WriteContext,
    request: WriteRequest,
    planned: Planned,
}

impl Prepared {
    /// The result this write will return if it commits as planned.
    pub fn result(&self) -> &WriteResult {
        match &self.planned {
            Planned::Replayed(result) | Planned::DryRun(result) => result,
            Planned::Ready(plan) => &plan.result,
        }
    }
}

/// Owns one project's store. Planning runs under a read lock so many
/// requests can be checked at once; only the final recheck and commit take
/// the write lock.
#[derive(Debug)]
pub struct ProjectWriter<S> {
    store: RwLock<S>,
    engine: Engine,
}

impl<S: DocumentStore> ProjectWriter<S> {
    pub fn new(store: S, engine: Engine) -> Self {
        Self {
            store: RwLock::new(store),
            engine,
        }
    }

    pub fn engine(&self) -> &Engine {
        &self.engine
    }

    /// Reads the store under the shared lock.
    pub fn read<T>(&self, f: impl FnOnce(&S) -> T) -> T {
        f(&self.read_guard())
    }

    /// Changes the store directly, outside the write path (seeding, or a
    /// checkpoint restore that advances the generation).
    pub fn with_store_mut<T>(&self, f: impl FnOnce(&mut S) -> T) -> T {
        f(&mut self.write_guard())
    }

    pub fn into_inner(self) -> S {
        self.store
            .into_inner()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn read_guard(&self) -> RwLockReadGuard<'_, S> {
        self.store
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn write_guard(&self) -> RwLockWriteGuard<'_, S> {
        self.store
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Plans a request against the store as it is now.
    pub fn prepare(&self, ctx: &WriteContext, request: &WriteRequest) -> Result<Prepared> {
        let store = self.read_guard();
        let planned = self.engine.plan(&*store, ctx, request)?;
        Ok(Prepared {
            ctx: ctx.clone(),
            request: request.clone(),
            planned,
        })
    }

    /// Commits a prepared write. If another write committed since it was
    /// planned, the request is planned again against the new state first.
    pub fn commit(&self, prepared: Prepared) -> Result<WriteOutcome> {
        let plan = match prepared.planned {
            Planned::Replayed(result) | Planned::DryRun(result) => {
                return Ok(WriteOutcome {
                    result,
                    commit: None,
                    notices: Vec::new(),
                });
            }
            Planned::Ready(plan) => plan,
        };
        let mut store = self.write_guard();
        let plan = if plan.seen.still_current(&*store)
            && store.receipt(&prepared.request.operation_id).is_none()
        {
            plan
        } else {
            let library_moved = store.project().library_revision != plan.seen.library;
            match self.engine.plan(&*store, &prepared.ctx, &prepared.request) {
                Ok(Planned::Ready(plan)) => plan,
                Ok(Planned::Replayed(result) | Planned::DryRun(result)) => {
                    return Ok(WriteOutcome {
                        result,
                        commit: None,
                        notices: Vec::new(),
                    });
                }
                Err(error) if library_moved => return Err(library_conflict(error)),
                Err(error) => return Err(error),
            }
        };
        let Plan {
            commit,
            result,
            notices,
            ..
        } = *plan;
        store.commit(&commit)?;
        Ok(WriteOutcome {
            result,
            commit: Some(commit),
            notices,
        })
    }

    /// Plans and commits a request.
    pub fn write(&self, ctx: &WriteContext, request: &WriteRequest) -> Result<WriteOutcome> {
        let prepared = self.prepare(ctx, request)?;
        self.commit(prepared)
    }
}

/// A batch that was valid when planned but no longer fits a library that
/// changed under it gets `conflict`, not the error of the replan, so the
/// caller knows to reread the library rather than fix the batch.
fn library_conflict(error: ProtocolError) -> ProtocolError {
    if matches!(
        error.code,
        ErrorCode::StaleRevision | ErrorCode::StaleGeneration | ErrorCode::OperationIdReused
    ) {
        return error;
    }
    let mut conflict = ProtocolError::new(
        ErrorCode::Conflict,
        format!(
            "The library changed while this batch was being checked, and the batch no longer \
             fits it: {}",
            error.message
        ),
    )
    .with_next_action("Read the library again and retry the batch.");
    conflict.details.op_index = error.details.op_index;
    conflict.details.path = error.details.path.clone();
    conflict
}
