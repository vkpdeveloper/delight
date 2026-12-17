//! The MCP endpoint at `/mcp`, over Streamable HTTP.
//!
//! Agents authenticate with a paired bearer token. `initialize` opens a session
//! and records who the agent is: its client (normalized to a kind such as
//! "claude", "codex" or "t3code"), the model and reasoning effort it declares, a
//! short two-word display name and a color. Every call carries that identity to
//! the engine as the author of the change and to the editor as presence, so
//! people can tell agents apart on the canvas.

pub mod tools;

use crate::{
    AppState,
    agents::{Agent, PALETTE},
    engine::{Call, Caller, CallerKind, Scope},
    error::{Error, ErrorCode, Result},
    projects::Handle,
    util::{clean_label, lock, now_millis, random_hex},
};
use axum::{
    Json,
    body::Bytes,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

pub const PROTOCOL_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
pub const SESSION_HEADER: &str = "mcp-session-id";
pub const VERSION_HEADER: &str = "mcp-protocol-version";
pub const MODEL_HEADER: &str = "x-delight-agent-model";
pub const REASONING_HEADER: &str = "x-delight-agent-reasoning";
pub const NAME_HEADER: &str = "x-delight-agent-name";

const READ_EVENT_GAP_MS: u64 = 100;

const INSTRUCTIONS: &str = "Delight is a design canvas shared with people. Use the project tool to find a project, \
then call context with `agent: { model, reasoning }` set to your exact model ID and reasoning effort, so people can \
see who is working. Read before you change anything. Every change needs `scope` (keep it to one artboard when you \
can), that scope's current `revision` and a new `operationId`. On stale_revision, read again and reapply your change. \
Retrying with the same operationId is safe.";

const ADJECTIVES: [&str; 32] = [
    "Amber", "Brisk", "Calm", "Clever", "Coral", "Daring", "Eager", "Gentle", "Golden", "Swift",
    "Lucky", "Merry", "Nimble", "Quiet", "Rapid", "Sunny", "Bright", "Bold", "Witty", "Jolly",
    "Keen", "Lively", "Mellow", "Noble", "Plucky", "Proud", "Silver", "Sly", "Steady", "Velvet",
    "Zesty", "Cosmic",
];
const ANIMALS: [&str; 32] = [
    "Fox", "Otter", "Heron", "Lynx", "Panda", "Falcon", "Badger", "Koala", "Marten", "Orca",
    "Puffin", "Raven", "Robin", "Seal", "Tiger", "Wren", "Bison", "Crane", "Dingo", "Gecko",
    "Ibis", "Jaguar", "Lemur", "Moose", "Newt", "Owl", "Quokka", "Stoat", "Swan", "Yak", "Zebra",
    "Hare",
];

const MODEL_KEYS: [&str; 7] = [
    "delight/model",
    "model",
    "modelId",
    "model_id",
    "modelName",
    "model_name",
    "llmModel",
];
const REASONING_KEYS: [&str; 8] = [
    "delight/reasoning",
    "reasoning",
    "reasoningEffort",
    "reasoning_effort",
    "effort",
    "modelReasoningEffort",
    "model_reasoning_effort",
    "thinking",
];

/// Who an agent session is, as shown to people and recorded with changes.
#[derive(Debug, Clone, Default)]
pub struct Identity {
    /// Normalized client kind: claude, codex, t3code, cursor and so on, or "other".
    pub client: String,
    /// How to show the client, such as "Claude" or "Codex".
    pub client_label: String,
    /// Name and version exactly as the client reported them.
    pub client_name: String,
    pub model: Option<String>,
    pub reasoning: Option<String>,
    /// Two-word display name, unique among active sessions.
    pub label: String,
    pub color: String,
}

pub struct Session {
    pub id: String,
    pub agent: Agent,
    pub protocol: String,
    identity: Mutex<Identity>,
    last_seen: AtomicU64,
    last_event: AtomicU64,
}

impl Session {
    pub fn identity(&self) -> Identity {
        lock(&self.identity).clone()
    }

    pub fn caller(&self) -> Caller {
        let identity = self.identity();
        Caller {
            kind: CallerKind::Agent,
            id: self.agent.id.clone(),
            name: self.agent.name.clone(),
            label: identity.label,
            color: identity.color,
            client: Some(identity.client),
            client_label: Some(identity.client_label),
            client_name: Some(identity.client_name).filter(|n| !n.is_empty()),
            model: identity.model,
            reasoning: identity.reasoning,
            session: self.id.clone(),
        }
    }

    fn touch(&self) {
        self.last_seen.store(now_millis(), Ordering::Relaxed);
    }

    /// Takes the model and reasoning effort from an object such as `clientInfo`
    /// or a request's `_meta`.
    pub fn declare_model(&self, value: &Value) {
        let model = pick(value, &MODEL_KEYS);
        let reasoning = pick(value, &REASONING_KEYS);
        if model.is_none() && reasoning.is_none() {
            return;
        }
        let mut identity = lock(&self.identity);
        if model.is_some() {
            identity.model = model;
        }
        if reasoning.is_some() {
            identity.reasoning = reasoning;
        }
    }

    /// Takes model, reasoning and an optional display name from `context`'s `agent` argument.
    pub fn declare(&self, value: &Value) {
        self.declare_model(value);
        let name = value
            .get("name")
            .and_then(Value::as_str)
            .map(|n| clean_label(n, 32));
        if let Some(name) = name.filter(|n| !n.is_empty()) {
            lock(&self.identity).label = name;
        }
    }

    fn declare_headers(&self, headers: &HeaderMap) {
        let get = |name: &str| {
            headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(|v| clean_label(v, 64))
                .filter(|v| !v.is_empty())
        };
        let (model, reasoning, name) = (get(MODEL_HEADER), get(REASONING_HEADER), get(NAME_HEADER));
        if model.is_none() && reasoning.is_none() && name.is_none() {
            return;
        }
        let mut identity = lock(&self.identity);
        if let Some(model) = model {
            identity.model = Some(model);
        }
        if let Some(reasoning) = reasoning {
            identity.reasoning = Some(reasoning);
        }
        if let Some(name) = name {
            identity.label = clean_label(&name, 32);
        }
    }
}

fn pick(value: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .filter_map(|k| value.get(*k))
        .find_map(|v| match v {
            Value::String(s) => Some(clean_label(s, 64)),
            Value::Number(n) => Some(n.to_string()),
            Value::Bool(true) => Some("on".into()),
            Value::Object(o) => o
                .get("effort")
                .or_else(|| o.get("level"))
                .and_then(Value::as_str)
                .map(|s| clean_label(s, 64)),
            _ => None,
        })
        .filter(|s| !s.is_empty())
}

/// Maps a client's reported name to a stable kind and a label to show.
pub fn normalize_client(name: &str) -> (String, String) {
    let lower = name.to_ascii_lowercase();
    let squashed: String = lower
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let known: [(&[&str], &str, &str); 12] = [
        (&["claude"], "claude", "Claude"),
        (&["codex"], "codex", "Codex"),
        (&["t3code", "t3chat"], "t3code", "T3 Code"),
        (&["cursor"], "cursor", "Cursor"),
        (&["windsurf", "codeium"], "windsurf", "Windsurf"),
        (&["gemini"], "gemini", "Gemini"),
        (&["opencode"], "opencode", "opencode"),
        (&["zed"], "zed", "Zed"),
        (&["cline"], "cline", "Cline"),
        (&["goose"], "goose", "Goose"),
        (
            &["copilot", "visualstudiocode", "vscode"],
            "vscode",
            "VS Code",
        ),
        (&["mcpinspector", "inspector"], "inspector", "MCP Inspector"),
    ];
    for (needles, kind, label) in known {
        if needles.iter().any(|n| squashed.contains(n)) {
            return (kind.into(), label.into());
        }
    }
    if squashed.starts_with("t3") {
        return ("t3code".into(), "T3 Code".into());
    }
    let label = clean_label(name, 32);
    if label.is_empty() {
        ("other".into(), "Agent".into())
    } else {
        ("other".into(), label)
    }
}

fn random_index(len: usize) -> usize {
    let bytes = uuid::Uuid::new_v4();
    let n = u64::from_le_bytes(bytes.as_bytes()[..8].try_into().unwrap_or([0; 8]));
    (n % len as u64) as usize
}

pub struct Sessions {
    map: Mutex<HashMap<String, Arc<Session>>>,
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

    /// Starts a session for an `initialize` request.
    pub fn create(&self, agent: &Agent, params: &Value, headers: &HeaderMap) -> Arc<Session> {
        let client_info = params.get("clientInfo").cloned().unwrap_or(Value::Null);
        let raw_name = client_info
            .get("name")
            .and_then(Value::as_str)
            .or_else(|| client_info.get("title").and_then(Value::as_str))
            .unwrap_or_default();
        let (client, client_label) = normalize_client(if raw_name.is_empty() {
            &agent.name
        } else {
            raw_name
        });
        let client_name = match client_info.get("version").and_then(Value::as_str) {
            Some(version) if !raw_name.is_empty() => {
                clean_label(&format!("{raw_name} {version}"), 80)
            }
            _ => clean_label(raw_name, 80),
        };
        let requested = params
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let protocol = if PROTOCOL_VERSIONS.contains(&requested) {
            requested.to_string()
        } else {
            PROTOCOL_VERSIONS[0].to_string()
        };

        let mut map = lock(&self.map);
        let now = now_millis();
        let idle = self.idle.as_millis() as u64;
        map.retain(|_, s| now.saturating_sub(s.last_seen.load(Ordering::Relaxed)) < idle);
        if map.len() >= self.max
            && let Some(oldest) = map
                .values()
                .min_by_key(|s| s.last_seen.load(Ordering::Relaxed))
                .map(|s| s.id.clone())
        {
            map.remove(&oldest);
        }

        let (labels, colors): (Vec<String>, Vec<String>) = map
            .values()
            .map(|s| {
                let identity = lock(&s.identity);
                (identity.label.clone(), identity.color.clone())
            })
            .unzip();
        let mut label = String::new();
        for _ in 0..64 {
            let candidate = format!(
                "{} {}",
                ADJECTIVES[random_index(ADJECTIVES.len())],
                ANIMALS[random_index(ANIMALS.len())]
            );
            if !labels.contains(&candidate) {
                label = candidate;
                break;
            }
        }
        if label.is_empty() {
            label = format!(
                "{} {}",
                ADJECTIVES[random_index(ADJECTIVES.len())],
                &random_hex(2)
            );
        }
        let usage = |color: &str| colors.iter().filter(|c| c.as_str() == color).count();
        let color = std::iter::once(agent.color.as_str())
            .chain(PALETTE)
            .min_by_key(|&c| usage(c))
            .unwrap_or(PALETTE[0])
            .to_string();

        let session = Arc::new(Session {
            id: format!("mcp_{}", random_hex(16)),
            agent: agent.clone(),
            protocol,
            identity: Mutex::new(Identity {
                client,
                client_label,
                client_name,
                model: None,
                reasoning: None,
                label,
                color,
            }),
            last_seen: AtomicU64::new(now),
            last_event: AtomicU64::new(0),
        });
        session.declare_model(&client_info);
        if let Some(meta) = params.get("_meta") {
            session.declare_model(meta);
        }
        session.declare_headers(headers);
        map.insert(session.id.clone(), session.clone());
        session
    }

    pub fn get(&self, id: &str, agent_id: &str) -> Option<Arc<Session>> {
        let map = lock(&self.map);
        let session = map.get(id)?;
        let idle = self.idle.as_millis() as u64;
        let fresh = now_millis().saturating_sub(session.last_seen.load(Ordering::Relaxed)) < idle;
        (session.agent.id == agent_id && fresh).then(|| session.clone())
    }

    pub fn remove(&self, id: &str, agent_id: &str) -> bool {
        let mut map = lock(&self.map);
        if map.get(id).is_some_and(|s| s.agent.id == agent_id) {
            map.remove(id);
            return true;
        }
        false
    }

    /// Drops sessions nobody has used for a while.
    pub fn sweep(&self) {
        let now = now_millis();
        let idle = self.idle.as_millis() as u64;
        lock(&self.map)
            .retain(|_, s| now.saturating_sub(s.last_seen.load(Ordering::Relaxed)) < idle);
    }

    /// Whether to publish an activity event now. Writes always are; reads are spaced out.
    fn allow_event(&self, session: &str, always: bool) -> bool {
        let Some(session) = lock(&self.map).get(session).cloned() else {
            return always;
        };
        let now = now_millis();
        let last = session.last_event.load(Ordering::Relaxed);
        if always || now.saturating_sub(last) >= READ_EVENT_GAP_MS {
            session.last_event.store(now, Ordering::Relaxed);
            return true;
        }
        false
    }

    /// Active agents, for the runtime page.
    pub fn summary(&self) -> Vec<Value> {
        lock(&self.map)
            .values()
            .map(|s| {
                let identity = s.identity();
                json!({
                    "agent": s.agent.name,
                    "client": identity.client,
                    "clientLabel": identity.client_label,
                    "model": identity.model,
                    "reasoning": identity.reasoning,
                    "label": identity.label,
                    "color": identity.color,
                })
            })
            .collect()
    }
}

// ---------------------------------------------------------------------------
// Tool execution, shared by MCP and the editor's live channel.

fn editor_url(state: &AppState, project_id: &str, scope: Option<&Scope>) -> String {
    let base = state.config.base_url();
    match scope.and_then(Scope::artboard) {
        Some(artboard) => format!("{base}/p/{project_id}?artboard={artboard}"),
        None => format!("{base}/p/{project_id}"),
    }
}

fn check_envelope(args: &Value) -> Result<(Scope, String)> {
    let next = json!({
        "nextStep": "Read the scope first to get its revision, then send scope, revision and a new operationId."
    });
    let scope = args
        .get("scope")
        .and_then(Scope::parse)
        .ok_or_else(|| {
            Error::invalid(
                "This change needs `scope`: \"artboard:<id>\", \"page:<id>\", \"library\" or \"project\".",
            )
            .with_details(next.clone())
        })?;
    if args.get("revision").and_then(Value::as_u64).is_none() {
        return Err(Error::invalid(
            "This change needs `revision`, the scope's revision from your last read.",
        )
        .with_details(next));
    }
    let operation_id = args
        .get("operationId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.len() <= 128 && !id.chars().any(char::is_control))
        .ok_or_else(|| {
            Error::invalid(
                "This change needs `operationId`, a new unique ID of up to 128 characters.",
            )
            .with_details(next)
        })?;
    Ok((scope, operation_id.to_string()))
}

#[allow(clippy::too_many_arguments)]
fn agent_presence(
    state: &AppState,
    handle: &Handle,
    caller: &Caller,
    tool: &str,
    phase: &str,
    scope: Option<&Scope>,
    targets: &[String],
    extra: Value,
) {
    let always = phase != "reading";
    if !state.mcp.allow_event(&caller.session, always) {
        return;
    }
    let mut value = json!({
        "kind": "agent",
        "agent": caller.to_json(),
        "phase": phase,
        "tool": tool,
        "scope": scope,
        "targets": targets,
        "at": now_millis(),
    });
    if let (Value::Object(map), Value::Object(extra)) = (&mut value, extra) {
        map.extend(extra);
    }
    handle.set_presence(
        &format!("agent:{}", caller.session),
        value,
        Some(state.config.limits.agent_presence_ttl),
    );
}

async fn project_tool(
    state: &Arc<AppState>,
    caller: &Caller,
    allowed: &[String],
    args: &Value,
) -> Result<Value> {
    let action = args.get("action").and_then(Value::as_str).unwrap_or("list");
    match action {
        "list" => {
            let mut projects = state.projects.list().await?;
            if !allowed.is_empty() {
                projects.retain(|p| {
                    p["file"]
                        .as_str()
                        .is_some_and(|f| allowed.iter().any(|a| a == f))
                });
            }
            for project in &mut projects {
                if let Some(id) = project["id"].as_str().map(str::to_string) {
                    project["editorUrl"] = json!(editor_url(state, &id, None));
                }
            }
            Ok(
                json!({ "projects": projects, "folder": state.projects.dir().display().to_string() }),
            )
        }
        "info" => {
            let project = args.get("project").and_then(Value::as_str).ok_or_else(|| {
                Error::invalid("Pass `project`, an ID or file name from the list.")
            })?;
            let handle = state.projects.resolve(project).await?;
            if !allowed.is_empty() && !allowed.contains(&handle.file) {
                return Err(forbidden_project());
            }
            let info = handle.info();
            Ok(json!({
                "project": info,
                "file": handle.file,
                "viewers": handle.viewers(),
                "present": handle.presence(),
                "editorUrl": editor_url(state, &info.id, None),
            }))
        }
        "create" => {
            if !allowed.is_empty() {
                return Err(Error::new(
                    ErrorCode::Forbidden,
                    "This agent's token is limited to certain projects, so it can't create new ones.",
                ));
            }
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Untitled");
            let handle = state.projects.create(name, None).await?;
            let info = handle.info();
            tracing::info!(file = %handle.file, by = %caller.label, "created a project");
            Ok(json!({
                "project": info,
                "file": handle.file,
                "editorUrl": editor_url(state, &info.id, None),
            }))
        }
        other => Err(Error::invalid(format!(
            "The project tool has no action \"{other}\". Use list, info or create."
        ))),
    }
}

fn forbidden_project() -> Error {
    Error::new(
        ErrorCode::Forbidden,
        "This agent's token doesn't cover that project.",
    )
}

fn selection(handle: &Handle) -> Value {
    let people: Vec<Value> = handle
        .presence()
        .into_iter()
        .filter(|p| p["state"]["kind"] == "person")
        .map(|p| {
            let state = &p["state"];
            json!({
                "person": state["viewer"],
                "selection": state.get("selection").cloned().unwrap_or_else(|| json!([])),
                "artboard": state.get("artboard"),
                "page": state.get("page"),
                "at": state.get("at"),
            })
        })
        .collect();
    json!({ "project": handle.id(), "people": people })
}

/// Runs one tool call for an agent or a person.
pub async fn execute(
    state: &Arc<AppState>,
    caller: &Caller,
    allowed: &[String],
    name: &str,
    args: Value,
) -> Result<Value> {
    let started = Instant::now();
    let tool = tools::find(name).ok_or_else(|| {
        Error::new(
            ErrorCode::InvalidRequest,
            format!(
                "There's no tool called \"{}\".",
                name.chars().take(64).collect::<String>()
            ),
        )
    })?;
    let mut args = match args {
        Value::Null => Value::Object(Map::new()),
        Value::Object(map) => Value::Object(map),
        _ => return Err(Error::invalid("Tool arguments must be an object.")),
    };
    if let Some(action) = args.get("action") {
        let valid = action.as_str().is_some_and(|a| tool.actions().contains(&a));
        if !valid {
            return Err(Error::invalid(format!(
                "The {} tool's action must be one of: {}.",
                tool.name,
                tool.actions().join(", ")
            )));
        }
    }
    if tool.name == "project" {
        return project_tool(state, caller, allowed, &args).await;
    }
    let project = args
        .get("project")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            Error::invalid(
                "Pass `project`, a project ID or file name. The project tool lists them.",
            )
        })?
        .to_string();
    let handle = state.projects.resolve(&project).await?;
    if !allowed.is_empty() && !allowed.contains(&handle.file) {
        return Err(forbidden_project());
    }
    let project_id = handle.id();
    args["project"] = json!(project_id);
    if tool.name == "selection" {
        return Ok(selection(&handle));
    }

    let mutating = tool.mutates(&args);
    let (scope, operation_id) = if mutating {
        let (scope, operation_id) = check_envelope(&args)?;
        (Some(scope), Some(operation_id))
    } else {
        (args.get("scope").and_then(Scope::parse), None)
    };
    let is_agent = caller.kind == CallerKind::Agent;
    let mut targets = if is_agent {
        tools::targets(&args, None)
    } else {
        Vec::new()
    };
    if is_agent {
        agent_presence(
            state,
            &handle,
            caller,
            tool.name,
            if mutating { "writing" } else { "reading" },
            scope.as_ref(),
            &targets,
            json!({ "operationId": operation_id }),
        );
    }

    let call = Call {
        tool: tool.name.to_string(),
        args,
        caller: caller.clone(),
        mutating,
        scope: scope.clone(),
        operation_id: operation_id.clone(),
    };
    let result = state.projects.call(handle.clone(), call).await;
    state.metrics.record(
        if mutating { "call.write" } else { "call.read" },
        started.elapsed(),
    );

    if is_agent && (mutating || result.is_err()) {
        let (phase, extra) = match &result {
            Ok(value) => {
                for id in tools::targets(&Value::Null, Some(value)) {
                    if !targets.contains(&id) && targets.len() < 16 {
                        targets.push(id);
                    }
                }
                (
                    "done",
                    json!({ "operationId": operation_id, "revision": value.get("revision") }),
                )
            }
            Err(err) => (
                "failed",
                json!({ "operationId": operation_id, "error": err.code.as_str() }),
            ),
        };
        agent_presence(
            state,
            &handle,
            caller,
            tool.name,
            phase,
            scope.as_ref(),
            &targets,
            extra,
        );
    }

    let mut value = result?;
    if let Value::Object(map) = &mut value {
        map.entry("editorUrl")
            .or_insert_with(|| json!(editor_url(state, &project_id, scope.as_ref())));
    }
    let size = serde_json::to_vec(&value).map_or(0, |v| v.len());
    if size > state.config.limits.max_result_bytes {
        return Err(Error::new(
            ErrorCode::ResultTooLarge,
            format!(
                "The result is {size} bytes, over the {} byte limit. Ask for less with depth, limit or a narrower node.",
                state.config.limits.max_result_bytes
            ),
        ));
    }
    Ok(value)
}

// ---------------------------------------------------------------------------
// HTTP transport.

fn rpc_error(id: Value, code: i64, message: &str, data: Option<Value>) -> Value {
    let mut error = json!({ "code": code, "message": message });
    if let Some(data) = data {
        error["data"] = data;
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": error })
}

fn http_error(status: StatusCode, code: i64, message: &str) -> Response {
    (status, Json(rpc_error(Value::Null, code, message, None))).into_response()
}

fn unauthorized() -> Response {
    let mut response = http_error(
        StatusCode::UNAUTHORIZED,
        -32001,
        "Delight needs a paired agent token. Run `delight pair --name \"Your agent\"` on the server and send the token as a Bearer token.",
    );
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"delight\""),
    );
    response
}

fn authenticate(state: &AppState, headers: &HeaderMap) -> Option<Agent> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    state.agents.authenticate(token)
}

fn tool_result(value: Value, is_error: bool) -> Value {
    let structured = match value {
        Value::Object(_) => value,
        other => json!({ "result": other }),
    };
    let text = serde_json::to_string(&structured).unwrap_or_default();
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": structured,
        "isError": is_error,
    })
}

async fn handle_request(
    state: &Arc<AppState>,
    session: &Arc<Session>,
    message: Value,
) -> Option<Value> {
    let method = message.get("method").and_then(Value::as_str)?.to_string();
    // A message without an ID is a notification, such as notifications/initialized.
    // Nothing to answer.
    let id = message.get("id").cloned().filter(|id| !id.is_null())?;
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let response = match method.as_str() {
        "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "initialize" => rpc_error(id, -32600, "This session is already initialized.", None),
        "tools/list" => json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": tools::list() } }),
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return Some(rpc_error(id, -32602, "tools/call needs a tool name.", None));
            };
            if tools::find(name).is_none() {
                return Some(rpc_error(
                    id,
                    -32602,
                    &format!(
                        "Unknown tool: {}",
                        name.chars().take(64).collect::<String>()
                    ),
                    None,
                ));
            }
            if let Some(meta) = params.get("_meta") {
                session.declare_model(meta);
            }
            let arguments = params.get("arguments").cloned().unwrap_or(Value::Null);
            if name == "context"
                && let Some(agent) = arguments.get("agent").filter(|a| a.is_object())
            {
                session.declare(agent);
            }
            let caller = session.caller();
            let allowed = session.agent.projects.clone();
            let result = match execute(state, &caller, &allowed, name, arguments).await {
                Ok(value) => tool_result(value, false),
                Err(err) => tool_result(json!({ "error": err.to_json() }), true),
            };
            json!({ "jsonrpc": "2.0", "id": id, "result": result })
        }
        _ => rpc_error(id, -32601, &format!("Method not found: {method}"), None),
    };
    Some(response)
}

fn initialize_result(session: &Session) -> Value {
    let identity = session.identity();
    json!({
        "protocolVersion": session.protocol,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": {
            "name": "delight",
            "title": "Delight",
            "version": env!("CARGO_PKG_VERSION"),
        },
        "instructions": INSTRUCTIONS,
        "_meta": {
            "delight/identity": {
                "label": identity.label,
                "color": identity.color,
                "client": identity.client,
            },
        },
    })
}

pub async fn post(State(state): State<Arc<AppState>>, headers: HeaderMap, body: Bytes) -> Response {
    let Some(agent) = authenticate(&state, &headers) else {
        return unauthorized();
    };
    if let Some(version) = headers.get(VERSION_HEADER) {
        let ok = version
            .to_str()
            .is_ok_and(|v| PROTOCOL_VERSIONS.contains(&v.trim()));
        if !ok {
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
        let session = state.mcp.create(&agent, &params, &headers);
        let identity = session.identity();
        tracing::info!(
            agent = %agent.name,
            client = %identity.client,
            model = identity.model.as_deref().unwrap_or("-"),
            label = %identity.label,
            "an agent connected"
        );
        let body = json!({ "jsonrpc": "2.0", "id": id, "result": initialize_result(&session) });
        let mut response = Json(body).into_response();
        if let Ok(value) = HeaderValue::from_str(&session.id) {
            response.headers_mut().insert(SESSION_HEADER, value);
        }
        return response;
    }

    let Some(session_id) = headers.get(SESSION_HEADER).and_then(|v| v.to_str().ok()) else {
        return http_error(
            StatusCode::BAD_REQUEST,
            -32600,
            "Missing Mcp-Session-Id. Send initialize first.",
        );
    };
    let Some(session) = state.mcp.get(session_id, &agent.id) else {
        return http_error(
            StatusCode::NOT_FOUND,
            -32001,
            "This session has ended or doesn't exist. Send initialize again.",
        );
    };
    session.touch();
    session.declare_headers(&headers);

    let mut responses = Vec::new();
    for message in messages {
        if let Some(response) = handle_request(&state, &session, message).await {
            responses.push(response);
        }
    }
    match (batch, responses.len()) {
        (_, 0) => StatusCode::ACCEPTED.into_response(),
        (false, _) => Json(responses.swap_remove(0)).into_response(),
        (true, _) => Json(Value::Array(responses)).into_response(),
    }
}

pub async fn get() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        [(header::ALLOW, "POST, DELETE")],
        "Delight's MCP endpoint answers POST requests with JSON and doesn't open an event stream.",
    )
        .into_response()
}

pub async fn delete(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let Some(agent) = authenticate(&state, &headers) else {
        return unauthorized();
    };
    let Some(session_id) = headers.get(SESSION_HEADER).and_then(|v| v.to_str().ok()) else {
        return http_error(StatusCode::BAD_REQUEST, -32600, "Missing Mcp-Session-Id.");
    };
    if state.mcp.remove(session_id, &agent.id) {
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

    #[test]
    fn normalizes_clients() {
        assert_eq!(normalize_client("claude-code").0, "claude");
        assert_eq!(normalize_client("Claude Desktop").0, "claude");
        assert_eq!(normalize_client("codex-mcp-client").0, "codex");
        assert_eq!(normalize_client("T3 Code").0, "t3code");
        assert_eq!(normalize_client("t3-code").0, "t3code");
        assert_eq!(normalize_client("Visual Studio Code").0, "vscode");
        assert_eq!(normalize_client("cursor-vscode").0, "cursor");
        let (kind, label) = normalize_client("my-bot");
        assert_eq!((kind.as_str(), label.as_str()), ("other", "my-bot"));
        assert_eq!(normalize_client("").1, "Agent");
    }

    #[test]
    fn picks_declared_identity() {
        let meta = json!({ "model": "claude-opus", "reasoningEffort": "high" });
        assert_eq!(pick(&meta, &MODEL_KEYS).as_deref(), Some("claude-opus"));
        assert_eq!(pick(&meta, &REASONING_KEYS).as_deref(), Some("high"));
        let nested = json!({ "reasoning": { "effort": "low" } });
        assert_eq!(pick(&nested, &REASONING_KEYS).as_deref(), Some("low"));
        assert_eq!(pick(&json!({}), &MODEL_KEYS), None);
    }

    #[test]
    fn sessions_get_distinct_names_and_colors() {
        let sessions = Sessions::new(100, Duration::from_secs(60));
        let agent: Agent = serde_json::from_value(json!({
            "id": "agt_1", "name": "Claude Code", "color": "#E5484D", "tokenSha256": "x", "createdAt": 0
        }))
        .unwrap();
        let headers = HeaderMap::new();
        let a = sessions.create(
            &agent,
            &json!({ "clientInfo": { "name": "claude-code", "version": "2.1" } }),
            &headers,
        );
        let b = sessions.create(&agent, &json!({ "clientInfo": { "name": "codex" }, "_meta": { "model": "gpt-x", "reasoning_effort": "low" } }), &headers);
        let (ia, ib) = (a.identity(), b.identity());
        assert_ne!(ia.label, ib.label);
        assert_ne!(ia.color, ib.color);
        assert_eq!(ia.client, "claude");
        assert_eq!(ia.client_name, "claude-code 2.1");
        assert_eq!(ib.client, "codex");
        assert_eq!(ib.model.as_deref(), Some("gpt-x"));
        assert_eq!(ib.reasoning.as_deref(), Some("low"));
        assert_eq!(ia.label.split(' ').count(), 2);
        assert!(sessions.get(&a.id, "agt_other").is_none());
        assert!(sessions.get(&a.id, "agt_1").is_some());
        b.declare(&json!({ "model": "gpt-y", "name": "Night Owl" }));
        let caller = b.caller();
        assert_eq!(caller.model.as_deref(), Some("gpt-y"));
        assert_eq!(caller.label, "Night Owl");
        assert_eq!(caller.client_label.as_deref(), Some("Codex"));
    }
}
