//! An MCP client over Streamable HTTP, like a coding agent.

use crate::{Result, SimError, fail, http};
use serde_json::{Value, json};
use std::net::SocketAddr;

pub const PROTOCOL_VERSION: &str = "2025-06-18";

/// Who an agent says it is.
#[derive(Clone, Debug)]
pub struct Identity {
    /// `clientInfo.name`, such as `codex-mcp-client` or `claude-code`.
    pub client_name: String,
    pub client_version: String,
    pub model: String,
    pub reasoning_effort: String,
    /// Declared in `context`; when absent the runtime infers it from
    /// `client_name`.
    pub client_kind: Option<String>,
}

pub struct McpClient {
    addr: SocketAddr,
    token: String,
    session: String,
    protocol: String,
    next_id: i64,
    pub identity: Identity,
}

/// A tool's answer: its structured output, or the `ProtocolError` as JSON.
pub type ToolResult = std::result::Result<Value, Value>;

impl McpClient {
    /// Runs `initialize` and `notifications/initialized`.
    pub async fn connect(addr: SocketAddr, token: &str, identity: Identity) -> Result<Self> {
        let auth = format!("Bearer {token}");
        let reply = http::post_json(
            addr,
            "/mcp",
            &[
                ("Authorization", auth.as_str()),
                ("Accept", "application/json, text/event-stream"),
            ],
            &json!({
                "jsonrpc": "2.0",
                "id": 0,
                "method": "initialize",
                "params": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {
                        "name": identity.client_name,
                        "version": identity.client_version,
                    },
                },
            }),
        )
        .await?;
        if reply.status != 200 {
            return fail(format!(
                "initialize failed with {}: {}",
                reply.status,
                reply.text()
            ));
        }
        let session = reply
            .header("mcp-session-id")
            .ok_or_else(|| SimError("initialize returned no Mcp-Session-Id.".into()))?
            .to_string();
        let body = reply.json()?;
        let protocol = body["result"]["protocolVersion"]
            .as_str()
            .unwrap_or(PROTOCOL_VERSION)
            .to_string();
        let client = Self {
            addr,
            token: token.to_string(),
            session,
            protocol,
            next_id: 1,
            identity,
        };
        let done = client
            .send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .await?;
        if done.status != 202 && done.status != 200 {
            return fail(format!("notifications/initialized got {}.", done.status));
        }
        Ok(client)
    }

    async fn send(&self, body: &Value) -> Result<http::Reply> {
        let auth = format!("Bearer {}", self.token);
        http::post_json(
            self.addr,
            "/mcp",
            &[
                ("Authorization", auth.as_str()),
                ("Accept", "application/json, text/event-stream"),
                ("Mcp-Session-Id", self.session.as_str()),
                ("MCP-Protocol-Version", self.protocol.as_str()),
            ],
            body,
        )
        .await
    }

    /// Calls a tool.
    pub async fn call(&mut self, tool: &str, arguments: Value) -> Result<ToolResult> {
        let id = self.next_id;
        self.next_id += 1;
        let reply = self
            .send(&json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": { "name": tool, "arguments": arguments },
            }))
            .await?;
        if reply.status != 200 {
            return fail(format!(
                "{tool} failed with {}: {}",
                reply.status,
                reply.text()
            ));
        }
        let body = reply.json()?;
        if let Some(error) = body.get("error") {
            return fail(format!("{tool} was refused: {error}"));
        }
        let result = &body["result"];
        if result["isError"].as_bool().unwrap_or(false) {
            let text = result["content"][0]["text"].as_str().unwrap_or_default();
            let error: Value = serde_json::from_str(text)
                .unwrap_or_else(|_| json!({ "error": { "code": "internal", "message": text } }));
            return Ok(Err(error["error"].clone()));
        }
        Ok(Ok(result["structuredContent"].clone()))
    }

    /// Declares the agent in `project` and returns the `context` output.
    pub async fn declare(&mut self, project: &str) -> Result<Value> {
        let mut agent = json!({
            "model": self.identity.model,
            "reasoningEffort": self.identity.reasoning_effort,
        });
        if let Some(kind) = &self.identity.client_kind {
            agent["clientKind"] = json!(kind);
        }
        match self
            .call("context", json!({ "projectId": project, "agent": agent }))
            .await?
        {
            Ok(output) => Ok(output),
            Err(error) => fail(format!("context was refused: {error}")),
        }
    }
}

/// A token for `/mcp`: the given one, or a new pairing from the runtime's
/// own API, which answers this computer without signing in.
pub async fn token(addr: SocketAddr, given: Option<String>) -> Result<String> {
    if let Some(token) = given.filter(|token| !token.trim().is_empty()) {
        return Ok(token);
    }
    let reply = http::post_json(
        addr,
        "/api/agents",
        &[],
        &json!({ "name": "agent-sim", "projects": [] }),
    )
    .await?;
    if reply.status != 201 && reply.status != 200 {
        return fail(format!(
            "Couldn't pair agent-sim ({}): {}. Pass --token or set DELIGHT_TOKEN, from `delight pair --name agent-sim --json`.",
            reply.status,
            reply.text()
        ));
    }
    reply.json()?["token"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| SimError("The pairing answer had no token.".into()))
}
