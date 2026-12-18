//! The trace's operation mix (plan section 6): 70% property or text edits,
//! 20% subtree inserts or replacements of 10 to 50 nodes, 10% move,
//! duplicate or delete. Inserts and removals balance: each writer keeps its
//! own layers near a target count, inserting and duplicating below it and
//! replacing and deleting above it.

use super::rng::Rng;
use serde::Serialize;

/// The three shares of the mix.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Family {
    /// Property or text edits, 70%.
    Edit,
    /// Subtree inserts or replacements, 20%.
    Subtree,
    /// Move, duplicate or delete, 10%.
    Structure,
}

/// One write's kind, reported separately in the summary.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OpKind {
    TextEdit,
    PropertyEdit,
    Insert,
    Replace,
    Move,
    Duplicate,
    Delete,
}

impl OpKind {
    pub const ALL: [OpKind; 7] = [
        OpKind::TextEdit,
        OpKind::PropertyEdit,
        OpKind::Insert,
        OpKind::Replace,
        OpKind::Move,
        OpKind::Duplicate,
        OpKind::Delete,
    ];

    pub fn name(self) -> &'static str {
        match self {
            OpKind::TextEdit => "text edit",
            OpKind::PropertyEdit => "property edit",
            OpKind::Insert => "subtree insert",
            OpKind::Replace => "subtree replace",
            OpKind::Move => "move",
            OpKind::Duplicate => "duplicate",
            OpKind::Delete => "delete",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            OpKind::TextEdit => "textEdit",
            OpKind::PropertyEdit => "propertyEdit",
            OpKind::Insert => "insert",
            OpKind::Replace => "replace",
            OpKind::Move => "move",
            OpKind::Duplicate => "duplicate",
            OpKind::Delete => "delete",
        }
    }
}

/// What a writer holds when it picks its next write.
#[derive(Clone, Copy, Debug)]
pub struct Holdings {
    /// Layers the writer made that still exist.
    pub live_nodes: usize,
    /// The count it keeps near.
    pub target_nodes: usize,
    /// Its subtrees (each a frame with text children).
    pub subtrees: usize,
}

/// Smallest and largest subtree, in nodes, frame included.
pub const SUBTREE_MIN: u64 = 10;
pub const SUBTREE_MAX: u64 = 50;

/// Picks the next write. The family follows the 70/20/10 mix; the kind
/// within it keeps inserts and removals in balance. With nothing to edit
/// yet, the writer inserts.
pub fn choose(rng: &mut Rng, held: Holdings) -> (Family, OpKind) {
    let roll = rng.unit();
    let below = held.live_nodes < held.target_nodes;
    if roll < 0.70 {
        let kind = if held.subtrees == 0 {
            OpKind::Insert
        } else if rng.below(2) == 0 {
            OpKind::TextEdit
        } else {
            OpKind::PropertyEdit
        };
        (Family::Edit, kind)
    } else if roll < 0.90 {
        let kind = if below || held.subtrees == 0 {
            OpKind::Insert
        } else {
            OpKind::Replace
        };
        (Family::Subtree, kind)
    } else {
        let kind = if held.subtrees == 0 {
            OpKind::Insert
        } else if rng.below(3) == 0 && held.subtrees >= 2 {
            OpKind::Move
        } else if below {
            OpKind::Duplicate
        } else {
            OpKind::Delete
        };
        (Family::Structure, kind)
    }
}

/// A subtree's size, frame included.
pub fn subtree_size(rng: &mut Rng) -> usize {
    rng.between(SUBTREE_MIN, SUBTREE_MAX) as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_mix_follows_seventy_twenty_ten() {
        let mut rng = Rng::new(42);
        let mut counts = [0usize; 3];
        let held = Holdings {
            live_nodes: 300,
            target_nodes: 300,
            subtrees: 10,
        };
        let draws = 200_000;
        for _ in 0..draws {
            let (family, _) = choose(&mut rng, held);
            counts[family as usize] += 1;
        }
        let share = |n: usize| n as f64 / draws as f64;
        assert!((share(counts[0]) - 0.70).abs() < 0.01, "{counts:?}");
        assert!((share(counts[1]) - 0.20).abs() < 0.01, "{counts:?}");
        assert!((share(counts[2]) - 0.10).abs() < 0.01, "{counts:?}");
    }

    #[test]
    fn trace_inserts_and_removals_balance() {
        let mut rng = Rng::new(3);
        let target = 300;
        let mut subtrees: Vec<usize> = Vec::new();
        let mut inserted = 0usize;
        let mut removed = 0usize;
        for _ in 0..50_000 {
            let live: usize = subtrees.iter().sum();
            let held = Holdings {
                live_nodes: live,
                target_nodes: target,
                subtrees: subtrees.len(),
            };
            match choose(&mut rng, held).1 {
                OpKind::Insert => {
                    let size = subtree_size(&mut rng);
                    inserted += size;
                    subtrees.push(size);
                }
                OpKind::Replace => {
                    let old = subtrees.remove(rng.below(subtrees.len() as u64) as usize);
                    let size = subtree_size(&mut rng);
                    removed += old;
                    inserted += size;
                    subtrees.push(size);
                }
                OpKind::Duplicate => {
                    let size = subtrees[rng.below(subtrees.len() as u64) as usize];
                    inserted += size;
                    subtrees.push(size);
                }
                OpKind::Delete => {
                    let old = subtrees.remove(rng.below(subtrees.len() as u64) as usize);
                    removed += old;
                }
                _ => {}
            }
        }
        let live: usize = subtrees.iter().sum();
        assert!(live >= target / 2 && live <= target * 2, "{live}");
        assert_eq!(inserted - removed, live);
        // Over a long run nearly everything inserted is removed again.
        assert!(removed as f64 / inserted as f64 > 0.95);
    }

    #[test]
    fn trace_writer_with_nothing_inserts() {
        let mut rng = Rng::new(9);
        let held = Holdings {
            live_nodes: 0,
            target_nodes: 300,
            subtrees: 0,
        };
        for _ in 0..1000 {
            assert_eq!(choose(&mut rng, held).1, OpKind::Insert);
        }
    }
}
