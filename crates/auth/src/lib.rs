//! Who may reach a Delight server, and what each person and agent may do.
//!
//! The server in `apps/server` holds the sockets, the session cookies and the
//! credential file; this crate holds the rules it applies to them, so each
//! rule can be tested on its own:
//!
//! - [`permission`]: the six [`Permission`]s a credential or a sign-in can
//!   hold (read, subscribe, write, export, inspect, restore).
//! - [`check_tool`] and [`check_sync`]: which permission an MCP tool call or a
//!   live sync message needs, and the `permission_denied` error when it is
//!   missing. A credential never sets an agent's identity: the model,
//!   reasoning effort and client kind still come from `context`.
//! - [`origin`]: whether a request's `Host` and `Origin` may reach the server
//!   at all ([`HostRules`]), which stops DNS rebinding and cross-origin
//!   WebSockets.
//! - [`link`]: design links carry stable IDs only and never grant access, so
//!   opening one without a session asks for sign-in ([`link::gate`]).
//! - [`remote`]: loopback by default; remote access only when asked for, and
//!   behind HTTPS ([`remote::check_listen`]).
//! - [`input`]: project file names, asset uploads and archive entries.
//!
//! Nothing here touches the network or the disk. `tests/access_boundaries.rs`
//! checks the same rules through a running server.

pub mod input;
pub mod link;
pub mod origin;
pub mod permission;
pub mod remote;
mod rules;

pub use origin::HostRules;
pub use permission::{Permission, Permissions};
pub use rules::{Holder, check, check_sync, check_tool, required_for_sync, required_for_tool};
