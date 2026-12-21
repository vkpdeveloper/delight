//! The tool dispatcher: parses arguments, enforces agent identity, calls
//! the handler and shapes the MCP result.

mod checks;
mod edits;
mod prototype;
mod reads;

use crate::backend::Backend;
use crate::catalog;
use crate::identity::{AgentSession, assign_identity};
use crate::util::{error, invalid_request};
use delight_protocol::mcp::{
    ComponentSummary, ModeSelection, SERVER_INSTRUCTIONS, TOOL_NAMES, check_agent_identity,
};
use delight_protocol::{
    Actor, ComponentDefinition, ComponentPropType, ErrorCode, MAX_LABEL_LEN, MAX_OPS_PER_BATCH,
    MAX_TSX_BYTES, NodeKind, Op, ProjectId, ProtocolError, WriteRequest, WriteResult,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::fmt;

/// One text block of an MCP tool result.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TextContent {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub text: String,
}

/// The MCP `tools/call` result: a short text answer for clients that read
/// only `content`, the typed answer in `structuredContent`, and `isError`
/// for tool errors (the structured content is then `{ "error": … }` with a
/// contract [`ProtocolError`]).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallToolResult {
    pub content: Vec<TextContent>,
    pub structured_content: Value,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_error: bool,
}

impl CallToolResult {
    fn success(summary: String, structured: Value) -> Self {
        let json = serde_json::to_string(&structured).unwrap_or_default();
        Self {
            content: vec![TextContent {
                kind: "text",
                text: format!("{summary}\n\n{json}"),
            }],
            structured_content: structured,
            is_error: false,
        }
    }

    fn failure(error: &ProtocolError) -> Self {
        let code = serde_json::to_value(error.code)
            .ok()
            .and_then(|code| code.as_str().map(str::to_owned))
            .unwrap_or_else(|| "error".into());
        let mut text = format!("{code}: {}", error.message);
        if let Some(next) = &error.details.next_action {
            text.push_str("\nNext: ");
            text.push_str(next);
        }
        let structured = serde_json::json!({ "error": error });
        text.push_str("\n\n");
        text.push_str(&serde_json::to_string(&structured).unwrap_or_default());
        Self {
            content: vec![TextContent { kind: "text", text }],
            structured_content: structured,
            is_error: true,
        }
    }

    /// The contract error of a failed call, if it failed.
    pub fn error(&self) -> Option<ProtocolError> {
        if !self.is_error {
            return None;
        }
        self.structured_content
            .get("error")
            .and_then(|error| serde_json::from_value(error.clone()).ok())
    }

    /// The typed answer of a successful call.
    pub fn output<T: DeserializeOwned>(&self) -> Option<T> {
        if self.is_error {
            return None;
        }
        serde_json::from_value(self.structured_content.clone()).ok()
    }
}

/// A call to a tool Delight does not have. The transport answers it with
/// JSON-RPC error `-32602`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnknownTool {
    pub name: String,
}

impl fmt::Display for UnknownTool {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "Unknown tool `{}`. Delight's tools are: {}.",
            self.name,
            TOOL_NAMES.join(", ")
        )
    }
}

impl std::error::Error for UnknownTool {}

/// A handler's answer: the typed output and a one-line summary.
pub(crate) struct Answer {
    structured: Value,
    summary: String,
}

pub(crate) type Handled = Result<Answer, ProtocolError>;

pub(crate) fn answer<T: Serialize>(output: &T, summary: impl Into<String>) -> Handled {
    let structured = serde_json::to_value(output).map_err(|err| {
        error(
            ErrorCode::Internal,
            format!("Could not encode the answer: {err}"),
        )
    })?;
    Ok(Answer {
        structured,
        summary: summary.into(),
    })
}

/// The 15 Delight tools over a [`Backend`].
pub struct McpTools<B: Backend> {
    backend: B,
}

impl<B: Backend> McpTools<B> {
    pub fn new(backend: B) -> Self {
        Self { backend }
    }

    pub fn backend(&self) -> &B {
        &self.backend
    }

    /// The `instructions` for the MCP `initialize` result.
    pub fn instructions(&self) -> &'static str {
        SERVER_INSTRUCTIONS
    }

    /// The `tools` array for `tools/list`.
    pub fn list_tools(&self) -> Vec<Value> {
        catalog::list_tools()
    }

    /// Runs one `tools/call`. Tool failures come back as a result with
    /// `isError`; only an unknown tool name is an `Err`.
    pub fn call_tool(
        &self,
        name: &str,
        arguments: Value,
        session: &mut AgentSession,
    ) -> Result<CallToolResult, UnknownTool> {
        if !TOOL_NAMES.contains(&name) {
            return Err(UnknownTool { name: name.into() });
        }
        let arguments = if arguments.is_null() {
            Value::Object(serde_json::Map::new())
        } else {
            arguments
        };
        let outcome = check_agent_identity(name, &arguments, session.agent_info())
            .and_then(|()| self.dispatch(name, arguments, session));
        Ok(match outcome {
            Ok(answer) => CallToolResult::success(answer.summary, answer.structured),
            Err(error) => CallToolResult::failure(&error),
        })
    }

    fn dispatch(&self, name: &str, arguments: Value, session: &mut AgentSession) -> Handled {
        match name {
            "project" => self.project(parse(arguments)?, session),
            "context" => self.context(parse(arguments)?, session),
            "selection" => self.selection(parse(arguments)?),
            "find" => self.find(parse(arguments)?),
            "read" => self.read(parse(arguments)?),
            "canvas" => self.canvas(parse(arguments)?, session),
            "write" => self.write(parse(arguments)?, session),
            "tokens" => self.tokens(parse(arguments)?, session),
            "components" => self.components(parse(arguments)?, session),
            "assets" => self.assets(parse(arguments)?, session),
            "inspect" => self.inspect(parse(arguments)?),
            "lint" => self.lint(parse(arguments)?, session),
            "history" => self.history(parse(arguments)?, session),
            "checkpoint" => self.checkpoint(parse(arguments)?, session),
            "export" => self.export(parse(arguments)?),
            other => Err(error(
                ErrorCode::Internal,
                format!("No handler for `{other}`."),
            )),
        }
    }

    /// The session's actor in `project`, made from its declaration the
    /// first time it works there.
    pub(crate) fn actor(
        &self,
        session: &mut AgentSession,
        project: &ProjectId,
    ) -> Result<Actor, ProtocolError> {
        let Some(declaration) = session.declaration().cloned() else {
            let mut error = error(
                ErrorCode::AgentIdentityRequired,
                "Call `context` first and declare your model and reasoning effort in `agent`.",
            );
            error.details.next_action = Some(
                "Call `context` with `agent: { model, reasoningEffort }`, then retry this call."
                    .into(),
            );
            return Err(error);
        };
        let previous = session.actor(project).cloned();
        let actor = self
            .backend
            .claim_agent(project, previous.as_ref(), &|others| {
                assign_identity(
                    &declaration,
                    session.session_id(),
                    session.client(),
                    previous.as_ref(),
                    others,
                )
            })?;
        if previous.as_ref() != Some(&actor) {
            session.set_actor(project.clone(), actor.clone());
        }
        Ok(actor)
    }

    /// Validates and commits a batch as the session's actor.
    pub(crate) fn commit(
        &self,
        request: &WriteRequest,
        session: &mut AgentSession,
    ) -> Result<WriteResult, ProtocolError> {
        validate_write(request)?;
        let actor = self.actor(session, &request.project_id)?;
        self.backend.write(request, &actor)
    }

    pub(crate) fn component_summaries(
        &self,
        project: &ProjectId,
        components: &[ComponentDefinition],
    ) -> Result<Vec<ComponentSummary>, ProtocolError> {
        let counts = self.backend.instance_counts(project)?;
        Ok(components
            .iter()
            .map(|component| summarize_component(component, counts.get(&component.id).copied()))
            .collect())
    }
}

/// Parses a tool's arguments into its input type.
fn parse<T: DeserializeOwned>(arguments: Value) -> Result<T, ProtocolError> {
    serde_json::from_value(arguments).map_err(|err| {
        let mut error = error(
            ErrorCode::InvalidRequest,
            format!("The arguments do not match the tool's input schema: {err}."),
        );
        error.details.next_action = Some(
            "Check the arguments against the input schema; the tool description has an example."
                .into(),
        );
        error
    })
}

/// The batch rules every mutation shares; revision checks are the
/// backend's.
pub fn validate_write(request: &WriteRequest) -> Result<(), ProtocolError> {
    if !request.operation_id.is_valid() {
        let mut error = invalid_request(
            "operationId",
            "`operationId` must be 1 to 128 characters from A-Z a-z 0-9 . _ : -.",
        );
        error.details.next_action = Some("Make a new unique ID for each new change.".into());
        return Err(error);
    }
    if request.ops.is_empty() {
        return Err(invalid_request("ops", "The batch has no ops."));
    }
    if request.ops.len() > MAX_OPS_PER_BATCH {
        let mut error = error(
            ErrorCode::PayloadTooLarge,
            format!(
                "A batch holds at most {MAX_OPS_PER_BATCH} ops; this one has {}.",
                request.ops.len()
            ),
        );
        error.details.path = Some("ops".into());
        error.details.next_action = Some("Split the change into smaller batches.".into());
        return Err(error);
    }
    if request
        .label
        .as_ref()
        .is_some_and(|label| label.chars().count() > MAX_LABEL_LEN)
    {
        return Err(invalid_request(
            "label",
            format!("`label` is at most {MAX_LABEL_LEN} characters."),
        ));
    }
    for (index, op) in request.ops.iter().enumerate() {
        let tsx = match op {
            Op::InsertTsx(op) => Some(&op.tsx),
            Op::ReplaceTsx(op) => Some(&op.tsx),
            _ => None,
        };
        if tsx.is_some_and(|tsx| tsx.len() > MAX_TSX_BYTES) {
            let mut error = error(
                ErrorCode::PayloadTooLarge,
                format!("TSX in one op is at most {MAX_TSX_BYTES} bytes."),
            );
            error.details.op_index = Some(index as u32);
            error.details.path = Some(format!("ops[{index}].tsx"));
            error.details.next_action = Some("Insert the markup in smaller pieces.".into());
            return Err(error);
        }
    }
    Ok(())
}

/// Checks every op of an `apply` batch belongs to the tool.
pub(crate) fn only_ops(
    request: &WriteRequest,
    tool: &str,
    allowed: impl Fn(&Op) -> bool,
    what: &str,
) -> Result<(), ProtocolError> {
    match request.ops.iter().position(|op| !allowed(op)) {
        None => Ok(()),
        Some(index) => {
            let mut error = invalid_request(
                &format!("write.ops[{index}]"),
                format!("`{tool}` applies {what} only."),
            );
            error.details.op_index = Some(index as u32);
            error.details.next_action = Some("Send other ops with `write` or `canvas`.".into());
            Err(error)
        }
    }
}

/// Checks an embedded batch targets the call's project.
pub(crate) fn same_project(
    request: &WriteRequest,
    project: &ProjectId,
) -> Result<(), ProtocolError> {
    if request.project_id == *project {
        Ok(())
    } else {
        Err(invalid_request(
            "write.projectId",
            "`write.projectId` must match `projectId`.",
        ))
    }
}

pub(crate) fn summarize_component(
    component: &ComponentDefinition,
    instance_count: Option<u64>,
) -> ComponentSummary {
    ComponentSummary {
        id: component.id.clone(),
        name: component.name.clone(),
        description: component.description.clone(),
        variants: component
            .variants
            .iter()
            .map(|axis| {
                let options: Vec<&str> = axis
                    .options
                    .iter()
                    .map(|option| option.name.as_str())
                    .collect();
                format!("{}: {}", axis.name, options.join(" | "))
            })
            .collect(),
        properties: component
            .properties
            .iter()
            .map(|property| {
                let kind = match property.prop_type {
                    ComponentPropType::String => "string".to_owned(),
                    ComponentPropType::Number => "number".to_owned(),
                    ComponentPropType::Boolean => "boolean".to_owned(),
                    ComponentPropType::Enum => property.options.join(" | "),
                };
                let required = if property.required { " (required)" } else { "" };
                format!("{}: {kind}{required}", property.name)
            })
            .collect(),
        instance_count: instance_count.unwrap_or(0),
    }
}

/// The camelCase name of a node kind, as in the schema.
pub(crate) fn kind_name(kind: NodeKind) -> String {
    serde_json::to_value(kind)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// `light` or the mode IDs of a selection, for summaries.
pub(crate) fn modes_label(modes: &ModeSelection) -> String {
    if modes.is_empty() {
        return "default modes".into();
    }
    modes
        .values()
        .map(|mode| mode.as_str())
        .collect::<Vec<_>>()
        .join(", ")
}

/// A short account of a write result.
pub(crate) fn write_summary(result: &WriteResult) -> String {
    if result.replayed {
        return format!(
            "Already applied as `{}`; returning the original result. Link: {}",
            result.operation_id, result.link
        );
    }
    let verb = if result.dry_run.is_some() {
        "Dry run, nothing saved"
    } else {
        "Saved"
    };
    let artboards: Vec<String> = result
        .artboards
        .iter()
        .map(|(id, revision)| format!("{id} at revision {revision}"))
        .collect();
    let mut text = format!("{verb}. Created {} item(s).", result.created.len());
    if !artboards.is_empty() {
        text.push_str(&format!(" Artboards: {}.", artboards.join(", ")));
    }
    text.push_str(&format!(
        " Document revision {}, library revision {}. Checks: structure {}, shadcn {}, visual {}. \
         Link: {}",
        result.document_revision,
        result.library_revision,
        check_label(&result.checks.structure),
        check_label(&result.checks.shadcn),
        check_label(&result.checks.visual),
        result.link
    ));
    text
}

pub(crate) fn check_label(status: &delight_protocol::CheckStatus) -> String {
    use delight_protocol::CheckStatus;
    match status {
        CheckStatus::Passed => "passed".into(),
        CheckStatus::Failed(failed) => format!("failed ({} issues)", failed.issue_count),
        CheckStatus::Pending => "pending".into(),
        CheckStatus::Unavailable(reason) => format!("unavailable ({})", reason.reason),
        CheckStatus::Skipped(reason) => format!("skipped ({})", reason.reason),
    }
}
