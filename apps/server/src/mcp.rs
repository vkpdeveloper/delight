//! The MCP endpoint at `/mcp`, over Streamable HTTP.
//!
//! Agents authenticate with a paired bearer token. `initialize` opens a
//! session whose ID is an [`AgentSessionId`], sent back in `Mcp-Session-Id`,
//! records the client's `clientInfo` as a [`ClientInfo`] and returns
//! [`SERVER_INSTRUCTIONS`]. `tools/list` returns the 15 tools from
//! [`delight_protocol::mcp::tools`]; `tools/call` goes to the
//! [`ToolHandler`](crate::boundary::ToolHandler) with the session's ID and
//! client, so the handler can stamp the agent on what it changes.
//!
//! Responses are JSON, or a server-sent event stream holding the response
//! when the client accepts only `text/event-stream`. A tool that fails
//! returns `isError: true` with the [`ProtocolError`] as JSON in its text, so
//! the agent sees the code and the next action. Malformed requests and
//! unknown tools are JSON-RPC errors with the `ProtocolError` as `data`.

use crate::{
    AppState,
    agents::Agent,
    boundary::ToolCall,
    util::{lock, now_millis},
};
use axum::{
    Json,
    body::Bytes,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use delight_auth::Permissions;
use delight_protocol::{
    AgentSessionId, ClientInfo, ErrorCode, ProtocolError,
    mcp::{SERVER_INSTRUCTIONS, TOOL_NAMES, call_mutates, tools},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

/// MCP protocol versions this endpoint speaks, newest first.
pub const PROTOCOL_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
pub const SESSION_HEADER: &str = "mcp-session-id";
pub const VERSION_HEADER: &str = "mcp-protocol-version";

/// Longest `clientInfo` name or version kept.
const MAX_CLIENT_FIELD: usize = 128;
/// The most JSON-RPC messages one POST may carry.
const MAX_BATCH: usize = 32;

/// One agent connection.
pub struct Session {
    pub id: AgentSessionId,
    /// The paired agent whose token opened it.
    pub agent_id: String,
    pub agent_name: String,
    pub allowed_files: Vec<String>,
    /// What the agent's token may do.
    pub permissions: Permissions,
    pub client: ClientInfo,
    pub protocol: String,
    pub created_at: u64,
    last_seen: AtomicU64,
    calls: AtomicU64,
}

impl Session {
    fn touch(&self) {
        self.last_seen.store(now_millis(), Ordering::Relaxed);
    }

    fn idle_for(&self, now: u64) -> u64 {
        now.saturating_sub(self.last_seen.load(Ordering::Relaxed))
    }
}

/// Open MCP sessions. Bounded: the least recently used goes first.
pub struct Sessions {
    map: Mutex<HashMap<AgentSessionId, Arc<Session>>>,
    max: usize,
    idle: Duration,
}

impl Sessions {
    pub fn new(max: usize, idle: Duration) -> Self {
        Self {
            map: Mutex::new(HashMap::new()),
            max: max.max(1),
            idle,
        }
    }

    pub fn count(&self) -> usize {
        lock(&self.map).len()
    }

    /// Opens a session. Also returns sessions it closed to make room, so the
    /// handler can be told.
    pub fn create(
        &self,
        agent: &Agent,
        client: ClientInfo,
        protocol: String,
    ) -> (Arc<Session>, Vec<AgentSessionId>) {
        let now = now_millis();
        let session = Arc::new(Session {
            id: AgentSessionId::generate(),
            agent_id: agent.id.clone(),
            agent_name: agent.name.clone(),
            allowed_files: agent.projects.clone(),
            permissions: agent.permissions,
            client,
            protocol,
            created_at: now,
            last_seen: AtomicU64::new(now),
            calls: AtomicU64::new(0),
        });
        let mut map = lock(&self.map);
        let mut closed = expire(&mut map, now, self.idle);
        while map.len() >= self.max {
            let Some(oldest) = map
                .values()
                .max_by_key(|s| s.idle_for(now))
                .map(|s| s.id.clone())
            else {
                break;
            };
            map.remove(&oldest);
            closed.push(oldest);
        }
        map.insert(session.id.clone(), session.clone());
        (session, closed)
    }

    /// The session, if it is open and belongs to this agent.
    pub fn get(&self, id: &AgentSessionId, agent_id: &str) -> Option<Arc<Session>> {
        let map = lock(&self.map);
        let session = map.get(id)?;
        let fresh = session.idle_for(now_millis()) < self.idle.as_millis() as u64;
        (session.agent_id == agent_id && fresh).then(|| session.clone())
    }

    pub fn remove(&self, id: &AgentSessionId, agent_id: &str) -> bool {
        let mut map = lock(&self.map);
        if map.get(id).is_some_and(|s| s.agent_id == agent_id) {
            map.remove(id);
            return true;
        }
        false
    }

    /// Closes sessions nobody has used for a while and returns their IDs.
    pub fn sweep(&self) -> Vec<AgentSessionId> {
        expire(&mut lock(&self.map), now_millis(), self.idle)
    }

    /// Connected agents, for the runtime page. Holds no secrets.
    pub fn summary(&self) -> Vec<Value> {
        let now = now_millis();
        let mut sessions: Vec<Value> = lock(&self.map)
            .values()
            .map(|s| {
                json!({
                    "sessionId": s.id,
                    "agent": s.agent_name,
                    "client": s.client,
                    "protocolVersion": s.protocol,
                    "calls": s.calls.load(Ordering::Relaxed),
                    "idleSecs": s.idle_for(now) / 1000,
                })
            })
            .collect();
        sessions.sort_by_key(|s| s["idleSecs"].as_u64());
        sessions
    }
}

fn expire(
    map: &mut HashMap<AgentSessionId, Arc<Session>>,
    now: u64,
    idle: Duration,
) -> Vec<AgentSessionId> {
    let idle = idle.as_millis() as u64;
    let expired: Vec<AgentSessionId> = map
        .values()
        .filter(|s| s.idle_for(now) >= idle)
        .map(|s| s.id.clone())
        .collect();
    for id in &expired {
        map.remove(id);
    }
    expired
}

/// The `tools/list` result, built once.
fn tool_list() -> &'static Value {
    static LIST: OnceLock<Value> = OnceLock::new();
    LIST.get_or_init(|| {
        let tools: Vec<Value> = tools()
            .into_iter()
            .map(|tool| {
                json!({
                    "name": tool.name,
                    "title": tool.title,
                    "description": tool.description,
                    "inputSchema": tool.input_schema,
                    "outputSchema": tool.output_schema,
                    "annotations": {
                        "title": tool.title,
                        "readOnlyHint": !tool.mutates,
                        "openWorldHint": false,
                    },
                })
            })
            .collect();
        json!({ "tools": tools })
    })
}

/// `clientInfo` from `initialize`. A missing or odd field becomes empty.
pub fn client_info(params: &Value) -> ClientInfo {
    let info = params.get("clientInfo");
    let field = |key: &str| {
        let value = info
            .and_then(|i| i.get(key))
            .and_then(Value::as_str)
            .unwrap_or_default();
        value
            .chars()
            .filter(|c| !c.is_control())
            .take(MAX_CLIENT_FIELD)
            .collect::<String>()
            .trim()
            .to_string()
    };
    ClientInfo {
        name: field("name"),
        version: field("version"),
    }
}

fn negotiate(params: &Value) -> String {
    let requested = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if PROTOCOL_VERSIONS.contains(&requested) {
        requested.to_string()
    } else {
        PROTOCOL_VERSIONS[0].to_string()
    }
}

fn rpc_error(id: Value, code: i64, message: &str, data: Option<&ProtocolError>) -> Value {
    let mut error = json!({ "code": code, "message": message });
    if let Some(data) = data {
        error["data"] = serde_json::to_value(data).unwrap_or(Value::Null);
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": error })
}

fn rpc_result(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn invalid_params(id: Value, message: &str, next: &str) -> Value {
    let error = ProtocolError::new(ErrorCode::InvalidRequest, message).with_next_action(next);
    rpc_error(id, -32602, message, Some(&error))
}

fn http_error(status: StatusCode, code: i64, message: &str) -> Response {
    (status, Json(rpc_error(Value::Null, code, message, None))).into_response()
}

fn unauthorized() -> Response {
    let error = ProtocolError::new(
        ErrorCode::Unauthorized,
        "Delight needs a paired agent token as a Bearer token.",
    )
    .with_next_action(
        "Run `delight pair --name \"Your agent\"` where Delight runs and use the token it prints.",
    );
    let body = rpc_error(Value::Null, -32001, &error.message, Some(&error));
    let mut response = (StatusCode::UNAUTHORIZED, Json(body)).into_response();
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"delight\""),
    );
    response
}

fn authenticate(state: &AppState, headers: &HeaderMap) -> Option<Agent> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.trim().split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    state.agents.authenticate(token.trim())
}

fn session_id(headers: &HeaderMap) -> Option<AgentSessionId> {
    let value = headers.get(SESSION_HEADER)?.to_str().ok()?;
    AgentSessionId::parse(value.trim()).ok()
}

/// Whether to answer with an event stream: only when JSON isn't accepted.
fn wants_stream(headers: &HeaderMap) -> bool {
    let accept = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    accept.contains("text/event-stream")
        && !accept.contains("application/json")
        && !accept.contains("*/*")
}

fn respond(stream: bool, body: Value) -> Response {
    if !stream {
        return Json(body).into_response();
    }
    let data = serde_json::to_string(&body).unwrap_or_default();
    (
        [
            (header::CONTENT_TYPE, "text/event-stream"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        format!("event: message\ndata: {data}\n\n"),
    )
        .into_response()
}

/// A successful tool result: the output as structured content and as text.
fn tool_ok(output: Value) -> Value {
    let text = serde_json::to_string(&output).unwrap_or_default();
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": output,
        "isError": false,
    })
}

/// A failed tool call. No structured content, because it wouldn't match the
/// tool's output schema; the error is in the text.
fn tool_error(error: &ProtocolError) -> Value {
    let text = serde_json::to_string(&json!({ "error": error })).unwrap_or_default();
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": true,
    })
}

/// Calls a tool. `budget` is how many result bytes this request may still
/// send: a read whose result would go over it fails with `payload_too_large`.
/// A call that changed the project always gets its result, because the change
/// is saved either way and an error would invite the agent to repeat it.
async fn call_tool(
    state: &Arc<AppState>,
    session: &Arc<Session>,
    id: Value,
    params: &Value,
    budget: &mut usize,
) -> Value {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return invalid_params(id, "tools/call needs a tool name.", "Send `params.name`.");
    };
    if !TOOL_NAMES.contains(&name) {
        let shown: String = name.chars().take(64).collect();
        let error = ProtocolError::new(
            ErrorCode::NotFound,
            format!("There's no tool named `{shown}`."),
        )
        .with_next_action("Call tools/list for the 15 tool names.");
        return rpc_error(id, -32602, &error.message, Some(&error));
    }
    let arguments = match params.get("arguments") {
        None | Some(Value::Null) => json!({}),
        Some(value @ Value::Object(_)) => value.clone(),
        Some(_) => {
            return invalid_params(
                id,
                "Tool arguments must be a JSON object.",
                "Send `params.arguments` as an object matching the tool's input schema.",
            );
        }
    };
    // What the token may do, and whether the input is safe to hand on.
    if let Err(error) = delight_auth::check_tool(session.permissions, name, &arguments)
        .and_then(|()| delight_auth::input::check_tool_input(name, &arguments))
    {
        return rpc_result(id, tool_error(&error));
    }
    let mutates = call_mutates(name, &arguments);
    session.calls.fetch_add(1, Ordering::Relaxed);
    let started = Instant::now();
    let outcome = state
        .tools
        .call(ToolCall {
            session_id: session.id.clone(),
            client: session.client.clone(),
            allowed_files: session.allowed_files.clone(),
            name: name.to_string(),
            arguments,
        })
        .await;
    state.metrics.record("mcp_call", started.elapsed());
    let result = match outcome {
        Ok(output) => {
            let size = serde_json::to_vec(&output).map(|v| v.len()).unwrap_or(0);
            if mutates {
                if size > *budget {
                    tracing::warn!(tool = name, size, "sent a large result for a saved change");
                }
                *budget = budget.saturating_sub(size);
                tool_ok(output)
            } else if size > *budget {
                let max = state.config.limits.max_result_bytes;
                let message = if *budget < max {
                    format!(
                        "The result is {size} bytes, over the {budget} bytes this batch has left."
                    )
                } else {
                    format!("The result is {size} bytes, over the {max}-byte limit.")
                };
                tool_error(
                    &ProtocolError::new(ErrorCode::PayloadTooLarge, message).with_next_action(
                        "Narrow the request: a smaller depth, one artboard or node, or a cursor. \
                         In a batch, send large reads on their own.",
                    ),
                )
            } else {
                *budget -= size;
                tool_ok(output)
            }
        }
        Err(error) => tool_error(&error),
    };
    rpc_result(id, result)
}

/// Answers one message, or nothing for a notification or a response.
async fn handle(
    state: &Arc<AppState>,
    session: &Arc<Session>,
    message: Value,
    budget: &mut usize,
) -> Option<Value> {
    let method = message.get("method").and_then(Value::as_str)?.to_string();
    let id = message.get("id").cloned().filter(|id| !id.is_null())?;
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    Some(match method.as_str() {
        "ping" => rpc_result(id, json!({})),
        "initialize" => rpc_error(id, -32600, "This session is already initialized.", None),
        "tools/list" => rpc_result(id, tool_list().clone()),
        "tools/call" => call_tool(state, session, id, &params, budget).await,
        _ => rpc_error(id, -32601, &format!("Method not found: {method}"), None),
    })
}

fn initialize_result(protocol: &str) -> Value {
    json!({
        "protocolVersion": protocol,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": {
            "name": "delight",
            "title": "Delight",
            "version": env!("CARGO_PKG_VERSION"),
        },
        "instructions": SERVER_INSTRUCTIONS,
    })
}

/// Tells the handler about sessions that ended.
fn closed(state: &AppState, ids: &[AgentSessionId]) {
    for id in ids {
        state.tools.session_closed(id);
    }
}

pub async fn post(State(state): State<Arc<AppState>>, headers: HeaderMap, body: Bytes) -> Response {
    let Some(agent) = authenticate(&state, &headers) else {
        return unauthorized();
    };
    if let Some(version) = headers.get(VERSION_HEADER) {
        let supported = version
            .to_str()
            .is_ok_and(|v| PROTOCOL_VERSIONS.contains(&v.trim()));
        if !supported {
            return http_error(
                StatusCode::BAD_REQUEST,
                -32600,
                &format!(
                    "Unsupported MCP-Protocol-Version. Supported: {}.",
                    PROTOCOL_VERSIONS.join(", ")
                ),
            );
        }
    }
    let stream = wants_stream(&headers);
    let message: Value = match serde_json::from_slice(&body) {
        Ok(message) => message,
        Err(_) => {
            return http_error(
                StatusCode::BAD_REQUEST,
                -32700,
                "Parse error: the body isn't JSON.",
            );
        }
    };
    let (batch, messages) = match message {
        Value::Array(items) if items.len() > MAX_BATCH => {
            return http_error(
                StatusCode::BAD_REQUEST,
                -32600,
                &format!("Send at most {MAX_BATCH} messages in one batch."),
            );
        }
        Value::Array(items) if !items.is_empty() && items.iter().all(Value::is_object) => {
            (true, items)
        }
        Value::Object(_) => (false, vec![message]),
        _ => return http_error(StatusCode::BAD_REQUEST, -32600, "Invalid request."),
    };

    let initialize = messages
        .iter()
        .any(|m| m.get("method").and_then(Value::as_str) == Some("initialize"));
    if initialize {
        if messages.len() != 1 {
            return http_error(
                StatusCode::BAD_REQUEST,
                -32600,
                "Send initialize on its own.",
            );
        }
        let message = &messages[0];
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
        let client = client_info(&params);
        let protocol = negotiate(&params);
        let (session, evicted) = state.mcp.create(&agent, client, protocol);
        closed(&state, &evicted);
        tracing::info!(
            agent = %agent.name,
            client = %session.client.name,
            version = %session.client.version,
            session = %session.id,
            "an agent connected"
        );
        let mut response = respond(stream, rpc_result(id, initialize_result(&session.protocol)));
        if let Ok(value) = HeaderValue::from_str(session.id.as_str()) {
            response.headers_mut().insert(SESSION_HEADER, value);
        }
        return response;
    }

    if !headers.contains_key(SESSION_HEADER) {
        return http_error(
            StatusCode::BAD_REQUEST,
            -32600,
            "Missing Mcp-Session-Id. Send initialize first.",
        );
    }
    let Some(session) = session_id(&headers).and_then(|id| state.mcp.get(&id, &agent.id)) else {
        return http_error(
            StatusCode::NOT_FOUND,
            -32001,
            "This session has ended or doesn't exist. Send initialize again.",
        );
    };
    session.touch();

    let mut budget = state.config.limits.max_result_bytes;
    let mut responses = Vec::new();
    for message in messages {
        if let Some(response) = handle(&state, &session, message, &mut budget).await {
            responses.push(response);
        }
    }
    match (batch, responses.len()) {
        (_, 0) => StatusCode::ACCEPTED.into_response(),
        (false, _) => respond(stream, responses.swap_remove(0)),
        (true, _) => respond(stream, Value::Array(responses)),
    }
}

/// No standalone event stream: the server never starts a conversation.
pub async fn get() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        [(header::ALLOW, "POST, DELETE")],
        "Delight's MCP endpoint answers POST requests and doesn't open a standalone event stream.",
    )
        .into_response()
}

pub async fn delete(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let Some(agent) = authenticate(&state, &headers) else {
        return unauthorized();
    };
    let Some(id) = session_id(&headers) else {
        return http_error(
            StatusCode::BAD_REQUEST,
            -32600,
            "Missing or malformed Mcp-Session-Id.",
        );
    };
    if state.mcp.remove(&id, &agent.id) {
        closed(&state, std::slice::from_ref(&id));
        StatusCode::NO_CONTENT.into_response()
    } else {
        http_error(
            StatusCode::NOT_FOUND,
            -32001,
            "This session has ended or doesn't exist.",
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(id: &str) -> Agent {
        serde_json::from_value(json!({
            "id": id, "name": "Paired", "color": "#E5484D", "tokenSha256": "x", "createdAt": 0
        }))
        .unwrap()
    }

    #[test]
    fn reads_client_info() {
        let info = client_info(
            &json!({ "clientInfo": { "name": "codex-mcp-client", "version": "0.9.1" } }),
        );
        assert_eq!(info.name, "codex-mcp-client");
        assert_eq!(info.version, "0.9.1");
        let missing = client_info(&json!({}));
        assert_eq!((missing.name.as_str(), missing.version.as_str()), ("", ""));
        let odd = client_info(&json!({ "clientInfo": { "name": "a\u{7}b", "version": 3 } }));
        assert_eq!((odd.name.as_str(), odd.version.as_str()), ("ab", ""));
    }

    #[test]
    fn negotiates_versions() {
        assert_eq!(
            negotiate(&json!({ "protocolVersion": "2025-06-18" })),
            "2025-06-18"
        );
        assert_eq!(
            negotiate(&json!({ "protocolVersion": "1999-01-01" })),
            PROTOCOL_VERSIONS[0]
        );
    }

    #[test]
    fn lists_the_contract_tools() {
        let tools = tool_list()["tools"].as_array().unwrap();
        let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, TOOL_NAMES);
        let context = &tools[1];
        assert_eq!(context["annotations"]["readOnlyHint"], true);
        assert_eq!(context["inputSchema"]["type"], "object");
        assert_eq!(tools[6]["annotations"]["readOnlyHint"], false);
    }

    #[test]
    fn sessions_belong_to_their_agent_and_are_bounded() {
        let sessions = Sessions::new(2, Duration::from_secs(60));
        let client = ClientInfo {
            name: "codex".into(),
            version: "1".into(),
        };
        let (a, closed) = sessions.create(&agent("agt_1"), client.clone(), "2025-06-18".into());
        assert!(closed.is_empty());
        assert!(a.id.is_valid());
        assert!(sessions.get(&a.id, "agt_2").is_none());
        assert!(sessions.get(&a.id, "agt_1").is_some());
        let (_b, _) = sessions.create(&agent("agt_1"), client.clone(), "2025-06-18".into());
        let (c, closed) = sessions.create(&agent("agt_1"), client, "2025-06-18".into());
        assert_eq!(closed.len(), 1);
        assert_eq!(sessions.count(), 2);
        assert!(!sessions.remove(&c.id, "agt_2"));
        assert!(sessions.remove(&c.id, "agt_1"));
    }
}
