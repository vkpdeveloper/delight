//! The 15 MCP tools Delight serves to coding agents.
//!
//! This crate turns a tool call into work against a [`Backend`] and back
//! into a compact, typed answer. It owns the rules every tool shares:
//!
//! - **Agent identity.** Each MCP session carries the `clientInfo` its client
//!   sent in `initialize` ([`AgentSession`]). An agent's first `context` call
//!   must declare its model and reasoning effort; until then every mutating
//!   call fails with `agent_identity_required`. The session's actor gets a
//!   two-word name and a color that no other agent in the project uses, and
//!   a client kind from the declaration or the client name (see
//!   [`identity`]).
//! - **Compact first answers.** Large lists are paged with `cursor` and
//!   `nextCursor`, definitions expand only on request, and reads are bounded
//!   by depth and size.
//! - **Explicit targets.** Every mutation names its project, an operation ID
//!   and the revisions it was made against; nothing assumes a focused tab.
//! - **Honest checks.** When the backend cannot render or lint, `inspect` and
//!   `lint` report `unavailable` with a reason, never `passed`.
//!
//! The transport (JSON-RPC over Streamable HTTP, sessions) lives in the
//! runtime. It calls [`McpTools::list_tools`] for `tools/list` and
//! [`McpTools::call_tool`] for `tools/call`, passing the caller's
//! [`AgentSession`]. [`MemoryBackend`] is an in-memory stand-in seeded with
//! a small project, used by the tests until the runtime implements
//! [`Backend`] over the real engine and store.

pub mod backend;
pub mod catalog;
pub mod identity;
pub mod memory;
pub mod paging;
pub mod tools;
pub mod util;

pub use backend::{
    AssetUpload, Availability, Backend, BackendResult, CheckpointRequest, LintRun, LintScope,
    RecoverRequest, UndoTargets,
};
pub use catalog::{list_tools, tool_example};
pub use identity::{AgentSession, assign_identity, validate_declaration};
pub use memory::MemoryBackend;
pub use tools::{CallToolResult, McpTools, TextContent, UnknownTool};
