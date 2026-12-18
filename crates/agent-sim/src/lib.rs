//! Scripted coding agents for Delight.
//!
//! - [`mcp::McpClient`] speaks MCP over Streamable HTTP to `/mcp`, with its
//!   own `clientInfo` name and version, and declares its model and reasoning
//!   effort through `context` like a real agent.
//! - [`script::Script`] is a TOML file naming the agents, where each writes
//!   and how long to run.
//! - [`run::run`] runs every agent at once against one project and reports
//!   how long each write took to be acknowledged (p50, p95, p99).

pub mod http;
pub mod mcp;
pub mod run;
pub mod script;

/// Something went wrong talking to the runtime.
#[derive(Debug)]
pub struct SimError(pub String);

impl std::fmt::Display for SimError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for SimError {}

pub type Result<T> = std::result::Result<T, SimError>;

pub(crate) fn fail<T>(message: impl Into<String>) -> Result<T> {
    Err(SimError(message.into()))
}
