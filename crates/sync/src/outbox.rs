//! One connection's outbound queue.
//!
//! Pushing never waits: the hub counts what each subscription has queued and
//! marks a subscription behind when its count passes the limit, so a slow
//! reader costs memory up to a bound and never time on the write path.

use delight_protocol::SubscriptionId;
use delight_protocol::sync::ServerMessage;
use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tokio::sync::Notify;

struct Item {
    message: ServerMessage,
    /// The subscription this message counts against, for patches and
    /// presence broadcasts. Replies and notices are not counted.
    subscription: Option<SubscriptionId>,
    queued_ms: u64,
}

#[derive(Default)]
struct Queue {
    items: VecDeque<Item>,
    counts: HashMap<SubscriptionId, usize>,
    closed: bool,
}

#[derive(Default)]
pub(crate) struct Outbox {
    queue: Mutex<Queue>,
    notify: Notify,
}

impl Outbox {
    fn lock(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Queues a message and returns how many messages its subscription now
    /// has queued (0 for uncounted messages).
    pub(crate) fn push(
        &self,
        message: ServerMessage,
        subscription: Option<&SubscriptionId>,
        now_ms: u64,
    ) -> usize {
        let count = {
            let mut queue = self.lock();
            if queue.closed {
                return 0;
            }
            let count = match subscription {
                Some(id) => {
                    let count = queue.counts.entry(id.clone()).or_insert(0);
                    *count += 1;
                    *count
                }
                None => 0,
            };
            queue.items.push_back(Item {
                message,
                subscription: subscription.cloned(),
                queued_ms: now_ms,
            });
            count
        };
        self.notify.notify_one();
        count
    }

    pub(crate) fn pop(&self) -> Option<ServerMessage> {
        let mut queue = self.lock();
        let item = queue.items.pop_front()?;
        if let Some(id) = &item.subscription
            && let Some(count) = queue.counts.get_mut(id)
        {
            *count = count.saturating_sub(1);
            if *count == 0 {
                queue.counts.remove(id);
            }
        }
        Some(item.message)
    }

    /// Drops every counted message of one subscription.
    pub(crate) fn purge(&self, subscription: &SubscriptionId) {
        let mut queue = self.lock();
        if queue.counts.remove(subscription).is_some() {
            queue
                .items
                .retain(|item| item.subscription.as_ref() != Some(subscription));
        }
    }

    /// When the oldest counted message was queued.
    pub(crate) fn oldest_counted_ms(&self) -> Option<u64> {
        self.lock()
            .items
            .iter()
            .find(|item| item.subscription.is_some())
            .map(|item| item.queued_ms)
    }

    /// Subscriptions with counted messages waiting.
    pub(crate) fn counted_subscriptions(&self) -> Vec<SubscriptionId> {
        self.lock().counts.keys().cloned().collect()
    }

    pub(crate) fn len(&self) -> usize {
        self.lock().items.len()
    }

    pub(crate) fn close(&self) {
        {
            let mut queue = self.lock();
            queue.closed = true;
            queue.items.clear();
            queue.counts.clear();
        }
        self.notify.notify_one();
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.lock().closed
    }

    pub(crate) async fn wait(&self) {
        self.notify.notified().await;
    }
}
