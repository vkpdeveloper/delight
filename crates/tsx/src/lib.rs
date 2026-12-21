//! The TSX subset agents read and write Delight designs in.
//!
//! Markup is never run. [`parse`] turns TSX written in the accepted subset
//! (see `docs/contracts.md`, section 12) into [`NodeDraft`]s: kind, layer
//! name, element tag, raw class string, static props, text and children.
//! Class strings stay raw here; mapping them to properties is the Tailwind
//! crate's job, wired in by the runtime.
//!
//! [`Tree::to_drafts`] goes the other way, from stored [`Node`]s to drafts,
//! and [`print`] writes drafts back as TSX with `data-id` on every element
//! and instance, for the `read` tool. Printing a subtree and parsing it back
//! gives the same drafts, so an unchanged `replaceTsx` after a `read` changes
//! nothing. Interactions are written as Delight's own `<Interaction>`
//! element inside the layer they belong to (see `docs/prototypes.md`); they
//! become the draft's `interactions`, never a node of their own.
//! Text written straight inside an element has no tag to carry a
//! `data-id`; [`adopt_text_ids`] gives it the identity of the stored text at
//! the same place.
//!
//! [`Node`]: delight_protocol::Node

mod catalog;
mod draft;
mod error;
mod identity;
mod parse;
mod print;
mod text;
mod tree;

pub use catalog::{Catalog, ComponentInfo, PropertyInfo};
pub use draft::{InteractionDraft, Location, NodeDraft, UNRESOLVED_SCREEN, default_name};
pub use identity::adopt_text_ids;
pub use parse::parse;
pub use print::print;
pub use tree::{ContentSource, MarkupSource, NoClassNames, RawClassNames, Snapshot, Tree};

/// The name of the element that fills a named slot of an instance:
/// `<Slot name="icon">…</Slot>`.
pub const SLOT_ELEMENT: &str = "Slot";

/// Default depth of a `read`: levels printed below the target.
pub const DEFAULT_DEPTH: u32 = 3;

/// Reads a subtree as TSX: the drafts of `roots` down to `depth` levels below
/// each root, printed. Returns the markup and which nodes had children left
/// out because of the depth limit.
pub fn read(
    tree: &Tree<'_>,
    roots: &[delight_protocol::NodeId],
    depth: u32,
    catalog: &Catalog,
    source: &dyn MarkupSource,
) -> Result<Printed, delight_protocol::ProtocolError> {
    let snapshot = tree.to_drafts(roots, depth, catalog, source)?;
    Ok(Printed {
        tsx: print(&snapshot.drafts, catalog),
        truncated: !snapshot.cut.is_empty(),
        cut: snapshot.cut,
    })
}

/// The result of [`read`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Printed {
    pub tsx: String,
    /// Whether any children were left out because of the depth limit.
    pub truncated: bool,
    /// Nodes printed without their children because of the depth limit.
    /// Read them by node to see deeper levels.
    pub cut: Vec<delight_protocol::NodeId>,
}
