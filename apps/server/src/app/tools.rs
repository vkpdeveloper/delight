//! MCP tool calls on the runtime.

use super::App;
use crate::{
    boundary::{BoxFuture, ToolCall, ToolHandler},
    util::lock,
};
use delight_mcp::{AgentSession, Backend};
use delight_protocol::{AgentSessionId, ClientInfo, ErrorCode, ProtocolError};
use serde_json::Value;
use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

impl App {
    /// The session's identity holder, made on its first call.
    fn session(&self, id: &AgentSessionId, client: &ClientInfo) -> Arc<Mutex<AgentSession>> {
        lock(&self.sessions)
            .entry(id.clone())
            .or_insert_with(|| Arc::new(Mutex::new(AgentSession::new(id.clone(), client.clone()))))
            .clone()
    }

    /// Refuses a call on a project outside the agent's paired files.
    fn check_files(&self, call: &ToolCall) -> Result<(), ProtocolError> {
        if call.allowed_files.is_empty() {
            return Ok(());
        }
        let file = if let Some(project) = call.arguments.get("projectId").and_then(Value::as_str) {
            self.runtime
                .list_projects()?
                .into_iter()
                .find(|summary| summary.project.id.as_str() == project)
                .map(|summary| summary.file_name)
        } else {
            call.arguments
                .get("fileName")
                .and_then(Value::as_str)
                .map(str::to_owned)
        };
        match file {
            Some(file) if !allows(&call.allowed_files, &file) => Err(ProtocolError::new(
                ErrorCode::PermissionDenied,
                format!("This agent's credential doesn't cover `{file}`."),
            )
            .with_next_action(
                "Ask the person to pair the agent with this project, or use another project.",
            )),
            _ => Ok(()),
        }
    }
}

fn allows(allowed: &[String], file: &str) -> bool {
    let stem = file
        .strip_suffix(&format!(".{}", delight_runtime::EXTENSION))
        .unwrap_or(file);
    allowed.iter().any(|a| a == file || a == stem)
}

fn internal(message: impl Into<String>) -> ProtocolError {
    ProtocolError::new(ErrorCode::Internal, message)
}

impl ToolHandler for App {
    fn call(&self, call: ToolCall) -> BoxFuture<Result<Value, ProtocolError>> {
        let app = self.clone();
        Box::pin(async move {
            let started = Instant::now();
            let checked = app.clone();
            let session = app.session(&call.session_id, &call.client);
            let tools = app.tools.clone();
            let name = call.name.clone();
            let result = tokio::task::spawn_blocking(move || {
                checked.check_files(&call)?;
                let mut session = lock(&session);
                tools
                    .call_tool(&call.name, call.arguments, &mut session)
                    .map_err(|unknown| {
                        ProtocolError::new(
                            ErrorCode::InvalidRequest,
                            format!("Delight has no tool `{}`.", unknown.name),
                        )
                    })
            })
            .await
            .map_err(|err| internal(format!("The tool call stopped unexpectedly: {err}.")))??;
            if name == "write" {
                app.metrics.record("write", started.elapsed());
            }
            match result.error() {
                Some(error) => Err(error),
                None if result.is_error => Err(internal("The tool failed without saying why.")),
                None => Ok(result.structured_content),
            }
        })
    }

    fn session_closed(&self, session_id: &AgentSessionId) {
        lock(&self.sessions).remove(session_id);
        self.runtime.agent_session_closed(session_id);
    }
}
