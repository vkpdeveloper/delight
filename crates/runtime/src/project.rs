//! One open project: its writer and the fair queue that orders its writes.

use crate::doc::{StoreDoc, lock};
use delight_engine::{FairQueue, ProjectWriter, QueueLimits};
use delight_protocol::{ErrorCode, ProjectId, ProtocolError};
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::Instant;

type Job = Box<dyn FnOnce(&ProjectWriter<StoreDoc>) + Send>;

struct QueueState {
    jobs: FairQueue<Job>,
    closed: bool,
}

struct Queue {
    state: Mutex<QueueState>,
    ready: Condvar,
}

/// An open `.delight` file. Writes and other changes run one at a time on
/// the project's own thread, taken fairly across callers; reads run on the
/// caller's thread.
pub struct OpenProject {
    pub id: ProjectId,
    pub file_name: String,
    pub path: PathBuf,
    writer: Arc<ProjectWriter<StoreDoc>>,
    queue: Arc<Queue>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl std::fmt::Debug for OpenProject {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OpenProject")
            .field("id", &self.id)
            .field("file_name", &self.file_name)
            .finish_non_exhaustive()
    }
}

impl OpenProject {
    pub fn start(
        id: ProjectId,
        file_name: String,
        path: PathBuf,
        writer: ProjectWriter<StoreDoc>,
        limits: QueueLimits,
    ) -> Arc<Self> {
        let writer = Arc::new(writer);
        let queue = Arc::new(Queue {
            state: Mutex::new(QueueState {
                jobs: FairQueue::new(limits),
                closed: false,
            }),
            ready: Condvar::new(),
        });
        let worker = {
            let writer = writer.clone();
            let queue = queue.clone();
            std::thread::Builder::new()
                .name(format!("delight-writes-{id}"))
                .spawn(move || work(&writer, &queue))
                .ok()
        };
        if worker.is_none() {
            tracing::error!(project = %id, "could not start the write thread");
        }
        Arc::new(Self {
            id,
            file_name,
            path,
            writer,
            queue,
            worker: Mutex::new(worker),
        })
    }

    /// Reads the project on the caller's thread.
    pub fn read<T>(&self, f: impl FnOnce(&StoreDoc) -> T) -> T {
        self.writer.read(f)
    }

    /// Runs `job` on the project's write thread after the jobs already
    /// queued, and waits for its answer. `caller` is the lane the job waits
    /// in: one lane per agent session or editor tab, so no caller can starve
    /// another.
    pub fn submit<T: Send + 'static>(
        &self,
        caller: &str,
        job: impl FnOnce(&ProjectWriter<StoreDoc>) -> Result<T, ProtocolError> + Send + 'static,
    ) -> Result<T, ProtocolError> {
        let (tx, rx) = mpsc::sync_channel(1);
        let job: Job = Box::new(move |writer| {
            let _ = tx.send(job(writer));
        });
        {
            let mut state = lock(&self.queue.state);
            if state.closed {
                return Err(not_open(&self.id));
            }
            state.jobs.push(caller, job)?;
        }
        self.queue.ready.notify_one();
        rx.recv().unwrap_or_else(|_| {
            Err(ProtocolError::new(
                ErrorCode::Internal,
                "The write stopped unexpectedly and was not saved.",
            )
            .with_next_action("Read the project again and retry the batch."))
        })
    }

    /// Writes still waiting.
    pub fn queued(&self) -> usize {
        lock(&self.queue.state).jobs.len()
    }

    /// Finishes the queued writes, then stops the write thread.
    pub fn close(&self) {
        lock(&self.queue.state).closed = true;
        self.queue.ready.notify_all();
        let worker = lock(&self.worker).take();
        if let Some(worker) = worker {
            if worker.thread().id() != std::thread::current().id() {
                let _ = worker.join();
            }
        }
    }
}

impl Drop for OpenProject {
    fn drop(&mut self) {
        self.close();
    }
}

pub(crate) fn not_open(id: &ProjectId) -> ProtocolError {
    ProtocolError::new(
        ErrorCode::ProjectNotOpen,
        format!("Project `{id}` is closed."),
    )
    .with_next_action("Open it with `project` action `open`.")
}

fn work(writer: &ProjectWriter<StoreDoc>, queue: &Queue) {
    loop {
        let job = {
            let mut state = lock(&queue.state);
            loop {
                if let Some((_, job)) = state.jobs.pop() {
                    break job;
                }
                if state.closed {
                    return;
                }
                state = queue
                    .ready
                    .wait(state)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
        };
        let started = Instant::now();
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job(writer)));
        if outcome.is_err() {
            tracing::error!("a write job panicked; its caller was told it failed");
        }
        lock(&queue.state).jobs.record_service(started.elapsed());
    }
}
