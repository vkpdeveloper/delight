//! How the trace reaches a server: its address, a pairing token for `/mcp`
//! and, for a server that asks people to sign in (the container), a session
//! cookie for `/api/metrics` and `/ws`.

use crate::{
    Result, SimError, http,
    mcp::{Identity, McpClient, ToolResult},
};
use serde_json::{Value, json};
use std::{net::SocketAddr, time::Duration};

#[derive(Clone, Debug)]
pub struct Server {
    pub url: String,
    pub addr: SocketAddr,
    pub token: String,
    /// `delight_session=...`, when the server needs a signed-in person.
    pub cookie: Option<String>,
}

impl Server {
    pub fn headers(&self) -> Vec<(&str, &str)> {
        match &self.cookie {
            Some(cookie) => vec![("Cookie", cookie.as_str())],
            None => Vec::new(),
        }
    }

    pub async fn get_json(&self, path: &str) -> Result<Value> {
        let reply = http::request(self.addr, "GET", path, &self.headers(), None).await?;
        if reply.status != 200 {
            return Err(SimError(format!(
                "GET {path} answered {}: {}",
                reply.status,
                reply.text()
            )));
        }
        reply.json()
    }

    pub async fn client(&self, identity: Identity) -> Result<McpClient> {
        McpClient::connect(self.addr, &self.token, identity).await
    }
}

/// What one call came to.
pub enum Answer {
    Ok(Value),
    /// The tool refused, with its `ProtocolError`.
    Refused(Value),
    /// No answer within the time allowed; the write may or may not have
    /// landed, so it is sent again with the same operation ID.
    TimedOut,
    /// The connection failed.
    Failed(String),
}

/// Calls a tool, giving up after `limit`.
pub async fn call(client: &mut McpClient, tool: &str, args: Value, limit: Duration) -> Answer {
    match tokio::time::timeout(limit, client.call(tool, args)).await {
        Err(_) => Answer::TimedOut,
        Ok(Err(err)) if err.0.contains("got no answer") => Answer::TimedOut,
        Ok(Err(err)) => Answer::Failed(err.0),
        Ok(Ok(result)) => from_result(result),
    }
}

fn from_result(result: ToolResult) -> Answer {
    match result {
        Ok(value) => Answer::Ok(value),
        Err(error) => Answer::Refused(error),
    }
}

/// The write result inside a `canvas` or `checkpoint` answer, or the answer
/// itself for `write`.
pub fn write_result(output: &Value) -> &Value {
    match output.get("result") {
        Some(result) if result.is_object() => result,
        _ => output,
    }
}

pub fn is_race(error: &Value) -> bool {
    matches!(
        error["code"].as_str(),
        Some("stale_revision" | "stale_generation" | "conflict")
    )
}

/// Wait asked for by `rate_limited` or `queue_full`.
pub fn retry_after(error: &Value) -> Option<Duration> {
    match error["code"].as_str() {
        Some("rate_limited" | "queue_full" | "busy") => Some(Duration::from_millis(
            error["retryAfterMs"]
                .as_u64()
                .or_else(|| error["details"]["retryAfterMs"].as_u64())
                .unwrap_or(250)
                .clamp(10, 5_000),
        )),
        _ => None,
    }
}

pub fn describe(error: &Value) -> String {
    format!(
        "{}: {}",
        error["code"].as_str().unwrap_or("error"),
        error["message"].as_str().unwrap_or_default()
    )
}

pub fn px(value: f64) -> Value {
    json!({ "kind": "number", "value": value, "unit": "px" })
}

pub fn text(value: &str) -> Value {
    json!({ "kind": "string", "value": value })
}

/// The Button component every seeded group links to.
pub fn button_component() -> Result<String> {
    delight_starter::component("Button")
        .map(|button| button.id.0.clone())
        .ok_or_else(|| SimError("The starter library has no Button.".into()))
}

pub fn identity(index: usize) -> Identity {
    // Writers present as the coding agents people use, in turn, as in the
    // six-writer script.
    const CLIENTS: [(&str, &str, &str, &str, Option<&str>); 4] = [
        ("codex-mcp-client", "0.40.0", "gpt-6.3-astra", "low", None),
        ("claude-code", "2.1.0", "claude-opus", "medium", None),
        (
            "cursor-vscode",
            "1.0.0",
            "composer-2",
            "medium",
            Some("cursor"),
        ),
        (
            "gemini-cli-mcp-client",
            "0.9.0",
            "gemini-pro",
            "medium",
            Some("gemini"),
        ),
    ];
    let (name, version, model, effort, kind) = CLIENTS[index % CLIENTS.len()];
    Identity {
        client_name: name.into(),
        client_version: version.into(),
        model: model.into(),
        reasoning_effort: effort.into(),
        client_kind: kind.map(str::to_string),
    }
}
