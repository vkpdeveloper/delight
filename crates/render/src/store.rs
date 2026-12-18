//! Bounded in-memory stores: finished renders, screenshots and the record
//! of what each render was drawn under.

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::sync::Arc;

/// A least-recently-inserted cache with a fixed number of entries.
#[derive(Debug)]
pub struct Recent<K, V> {
    map: HashMap<K, V>,
    order: VecDeque<K>,
    capacity: usize,
}

impl<K: Clone + Eq + Hash, V: Clone> Recent<K, V> {
    pub fn new(capacity: usize) -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            capacity: capacity.max(1),
        }
    }

    pub fn get(&self, key: &K) -> Option<V> {
        self.map.get(key).cloned()
    }

    pub fn insert(&mut self, key: K, value: V) {
        if self.map.insert(key.clone(), value).is_none() {
            self.order.push_back(key);
        }
        while self.order.len() > self.capacity {
            if let Some(old) = self.order.pop_front() {
                self.map.remove(&old);
            }
        }
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
}

/// PNG screenshots by ID, dropping the oldest past a byte budget.
#[derive(Debug)]
pub struct Screenshots {
    images: HashMap<String, Arc<Vec<u8>>>,
    order: VecDeque<String>,
    bytes: usize,
    budget: usize,
}

impl Screenshots {
    pub fn new(budget: usize) -> Self {
        Self {
            images: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            budget,
        }
    }

    /// Keeps `png` and returns its ID: unguessable, so a link to it doesn't
    /// reveal any other screenshot.
    pub fn insert(&mut self, png: Vec<u8>) -> String {
        let id = screenshot_id();
        self.bytes += png.len();
        self.images.insert(id.clone(), Arc::new(png));
        self.order.push_back(id.clone());
        while self.bytes > self.budget && self.order.len() > 1 {
            if let Some(old) = self.order.pop_front()
                && let Some(image) = self.images.remove(&old)
            {
                self.bytes -= image.len();
            }
        }
        id
    }

    pub fn get(&self, id: &str) -> Option<Arc<Vec<u8>>> {
        self.images.get(id).cloned()
    }

    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

/// 32 hex characters from the random tails of two UUID v7s.
fn screenshot_id() -> String {
    let tail = |body: String| body[body.len().saturating_sub(16)..].to_owned();
    format!(
        "{}{}",
        tail(delight_protocol::new_id_body()),
        tail(delight_protocol::new_id_body())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_drops_the_oldest() {
        let mut cache = Recent::new(2);
        cache.insert("a", 1);
        cache.insert("b", 2);
        cache.insert("c", 3);
        assert_eq!(cache.get(&"a"), None);
        assert_eq!(cache.get(&"c"), Some(3));
        assert_eq!(cache.len(), 2);
    }

    #[test]
    fn screenshots_keep_to_their_budget() {
        let mut shots = Screenshots::new(10);
        let first = shots.insert(vec![0; 6]);
        let second = shots.insert(vec![0; 6]);
        assert!(shots.get(&first).is_none());
        assert!(shots.get(&second).is_some());
        assert_eq!(shots.bytes(), 6);
        assert_ne!(first, second);
        assert_eq!(second.len(), 32);
    }
}
