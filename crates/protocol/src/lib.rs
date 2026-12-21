//! Shared contracts for Delight.
//!
//! This crate is the source of truth for every shape that crosses a boundary:
//! the `.delight` document model, edit operations and revisions, prototypes,
//! the 15 MCP tools, the live sync protocol between the runtime and the
//! editor, and error codes. The TypeScript package `@delight/protocol`
//! mirrors it with zod schemas, and the golden fixtures in `fixtures/` are
//! checked by both test suites so the two stay in step.
//!
//! JSON conventions, shared by every type here:
//! - Field names are camelCase. Enum values are camelCase strings.
//! - Tagged unions carry their tag in a named field (`kind`, `op`, `type`,
//!   `action` or `status`) next to the variant's own fields.
//! - Optional fields are omitted when absent, never `null`.
//! - Prototype fields are the exception: `interactions` on a node and
//!   `removeFlow` on `updateArtboard` are left out when empty or false, so
//!   files, checkpoints and requests written before prototypes existed stay
//!   byte-identical.
//! - Lists, maps and booleans are always present in output and may be
//!   omitted in input, where they default to empty or `false`.
//! - Revisions and generations are non-negative integers below 2^53.
//! - Timestamps are RFC 3339 strings in UTC.

pub mod actor;
pub mod error;
pub mod history;
pub mod ids;
pub mod issues;
pub mod library;
pub mod link;
pub mod mcp;
pub mod model;
pub mod ops;
pub mod props;
pub mod prototype;
pub mod sync;
pub mod write;

pub use actor::*;
pub use error::*;
pub use history::*;
pub use ids::*;
pub use issues::*;
pub use library::*;
pub use link::*;
pub use model::*;
pub use ops::*;
pub use props::*;
pub use prototype::*;
pub use write::*;

/// Version of the `.delight` file format these contracts describe.
pub const FORMAT_VERSION: u32 = 1;
