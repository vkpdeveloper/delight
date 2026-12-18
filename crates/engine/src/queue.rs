//! A fair write queue: one lane per caller, served round robin, so one
//! caller flooding writes cannot starve another.

use delight_protocol::{ErrorCode, ProtocolError};
use std::collections::{BTreeMap, VecDeque};
use std::time::Duration;

/// How many writes may wait.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct QueueLimits {
    /// Waiting writes from one caller (one session) before `rate_limited`.
    pub per_caller: usize,
    /// Waiting writes in total before `queue_full`.
    pub total: usize,
}

impl Default for QueueLimits {
    fn default() -> Self {
        Self {
            per_caller: 64,
            total: 1024,
        }
    }
}

/// Smallest retry hint, in milliseconds.
const MIN_RETRY_MS: u64 = 10;

/// Writes waiting for one project's writer. Not thread safe on its own; the
/// runtime keeps it behind the same lock that wakes the writer task.
#[derive(Debug)]
pub struct FairQueue<T> {
    limits: QueueLimits,
    lanes: BTreeMap<String, VecDeque<T>>,
    /// Callers with waiting writes, in the order they are served next.
    rotation: VecDeque<String>,
    len: usize,
    /// Moving average of how long one write takes to serve.
    average_service: Duration,
}

impl<T> Default for FairQueue<T> {
    fn default() -> Self {
        Self::new(QueueLimits::default())
    }
}

impl<T> FairQueue<T> {
    pub fn new(limits: QueueLimits) -> Self {
        Self {
            limits,
            lanes: BTreeMap::new(),
            rotation: VecDeque::new(),
            len: 0,
            average_service: Duration::from_millis(5),
        }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Writes waiting from one caller.
    pub fn lane_len(&self, caller: &str) -> usize {
        self.lanes.get(caller).map_or(0, VecDeque::len)
    }

    /// Adds a write to its caller's lane. Fails with `rate_limited` when the
    /// caller already has its share waiting, or `queue_full` when the whole
    /// queue is full; the caller retries the same request later.
    pub fn push(&mut self, caller: &str, item: T) -> Result<(), ProtocolError> {
        let waiting = self.lane_len(caller);
        if waiting >= self.limits.per_caller {
            return Err(ProtocolError::new(
                ErrorCode::RateLimited,
                "Too many writes from this session.",
            )
            .with_next_action("Wait and retry the same request.")
            .with_retry_after_ms(self.retry_after(waiting)));
        }
        if self.len >= self.limits.total {
            return Err(ProtocolError::new(
                ErrorCode::QueueFull,
                "This project has too many writes waiting.",
            )
            .with_next_action("Wait and retry the same request.")
            .with_retry_after_ms(self.retry_after(self.len)));
        }
        let lane = self.lanes.entry(caller.to_owned()).or_default();
        if lane.is_empty() {
            self.rotation.push_back(caller.to_owned());
        }
        lane.push_back(item);
        self.len += 1;
        Ok(())
    }

    /// The next write to serve: the head of the next caller's lane in the
    /// rotation. A caller with more waiting goes to the back.
    pub fn pop(&mut self) -> Option<(String, T)> {
        let caller = self.rotation.pop_front()?;
        let lane = self.lanes.get_mut(&caller)?;
        let item = lane.pop_front()?;
        self.len -= 1;
        if lane.is_empty() {
            self.lanes.remove(&caller);
        } else {
            self.rotation.push_back(caller.clone());
        }
        Some((caller, item))
    }

    /// Records how long serving one write took, to keep retry hints honest.
    pub fn record_service(&mut self, took: Duration) {
        // Exponential moving average with weight 1/8.
        let average = self.average_service.as_secs_f64();
        let next = average + (took.as_secs_f64() - average) / 8.0;
        self.average_service = Duration::from_secs_f64(next.max(0.0));
    }

    fn retry_after(&self, ahead: usize) -> u64 {
        let ms = self.average_service.as_secs_f64() * 1000.0 * ahead as f64;
        (ms.ceil() as u64).max(MIN_RETRY_MS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn callers_are_served_in_turn() {
        let mut queue = FairQueue::default();
        for i in 0..3 {
            queue.push("a", format!("a{i}")).unwrap();
        }
        queue.push("b", "b0".to_owned()).unwrap();
        let order: Vec<String> = std::iter::from_fn(|| queue.pop().map(|(_, item)| item)).collect();
        assert_eq!(order, ["a0", "b0", "a1", "a2"]);
        assert!(queue.is_empty());
    }

    #[test]
    fn a_flooding_caller_is_rate_limited_alone() {
        let mut queue = FairQueue::new(QueueLimits {
            per_caller: 2,
            total: 10,
        });
        queue.push("a", 1).unwrap();
        queue.push("a", 2).unwrap();
        let error = queue.push("a", 3).unwrap_err();
        assert_eq!(error.code, ErrorCode::RateLimited);
        assert_eq!(error.message, "Too many writes from this session.");
        assert!(error.details.retry_after_ms.unwrap() >= MIN_RETRY_MS);
        queue.push("b", 4).unwrap();
        assert_eq!(queue.len(), 3);
    }

    #[test]
    fn the_whole_queue_has_a_limit() {
        let mut queue = FairQueue::new(QueueLimits {
            per_caller: 5,
            total: 2,
        });
        queue.push("a", 1).unwrap();
        queue.push("b", 2).unwrap();
        assert_eq!(queue.push("c", 3).unwrap_err().code, ErrorCode::QueueFull);
    }
}
