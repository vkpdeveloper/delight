//! Error codes shared by MCP tools, the write path and live sync.
//!
//! Codes are stable; messages are for people. A failure always says which op
//! failed, what the current state is and the next safe action, so an agent
//! can recover without guessing.

use crate::ids::{ArtboardId, Generation, Revision};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    // Request shape.
    InvalidRequest,
    InvalidOp,
    PayloadTooLarge,
    // Identity and access.
    Unauthorized,
    PermissionDenied,
    AgentIdentityRequired,
    // Targets.
    NotFound,
    ProjectNotOpen,
    Locked,
    // Concurrency.
    StaleRevision,
    StaleGeneration,
    OperationIdReused,
    Conflict,
    // Validation.
    InvalidTsx,
    UnknownComponent,
    UnknownClass,
    UnknownProperty,
    TypeMismatch,
    UnitMismatch,
    TokenCycle,
    UnresolvedAlias,
    ReferencedByOthers,
    MigrationRequired,
    PolicyBlocked,
    // Capacity.
    RateLimited,
    QueueFull,
    // Checks.
    RenderUnavailable,
    LintUnavailable,
    // Files.
    UnsupportedFormat,
    NewerFormat,
    IntegrityFailed,
    DiskFull,
    Io,
    // Anything else.
    Internal,
}

impl ErrorCode {
    /// Whether retrying the same request later may succeed.
    pub fn is_retryable(self) -> bool {
        matches!(
            self,
            Self::RateLimited | Self::QueueFull | Self::RenderUnavailable | Self::LintUnavailable
        )
    }
}

/// An error returned by any Delight interface.
///
/// The optional fields live in a boxed [`ErrorDetails`] that serde flattens,
/// so the JSON shape is one flat object while the Rust value stays small
/// enough to return in a `Result` (code, message and one pointer).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(flatten)]
    pub details: Box<ErrorDetails>,
}

/// The optional parts of a [`ProtocolError`]. Every field is omitted from the
/// JSON when absent.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ErrorDetails {
    /// Index of the failing op in the batch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub op_index: Option<u32>,
    /// Path to the offending value, such as `ops[2].set.fill` or a token
    /// alias chain `action.primary -> indigo.600 -> action.primary`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// For TSX errors, the 1-based line and column.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    /// The current markup of the target, so the caller can rebase.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
    /// What to do next, in one sentence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_action: Option<String>,
    /// Current revisions, for stale and conflict errors.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current: Option<CurrentRevisions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
}

/// The project's revisions at the time of an error.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CurrentRevisions {
    pub generation: Generation,
    pub document_revision: Revision,
    pub library_revision: Revision,
    #[serde(default)]
    pub artboards: BTreeMap<ArtboardId, Revision>,
}

impl ProtocolError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: Box::default(),
        }
    }

    /// Sets the one-sentence hint for what the caller should do next.
    pub fn with_next_action(mut self, next_action: impl Into<String>) -> Self {
        self.details.next_action = Some(next_action.into());
        self
    }

    /// Sets the index of the failing op in the batch.
    pub fn with_op_index(mut self, op_index: u32) -> Self {
        self.details.op_index = Some(op_index);
        self
    }

    /// Sets the path to the offending value.
    pub fn with_path(mut self, path: impl Into<String>) -> Self {
        self.details.path = Some(path.into());
        self
    }

    /// Sets the project's current revisions, for stale and conflict errors.
    pub fn with_current(mut self, current: CurrentRevisions) -> Self {
        self.details.current = Some(current);
        self
    }

    /// Sets how long the caller should wait before retrying.
    pub fn with_retry_after_ms(mut self, retry_after_ms: u64) -> Self {
        self.details.retry_after_ms = Some(retry_after_ms);
        self
    }
}

impl std::fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let code = serde_json::to_value(self.code)
            .ok()
            .and_then(|value| value.as_str().map(str::to_owned))
            .unwrap_or_default();
        write!(f, "{code}: {}", self.message)
    }
}

impl std::error::Error for ProtocolError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_error_stays_small_enough_to_return() {
        // `clippy::result_large_err` fires at 128 bytes. Keep the error to a
        // code, a message and one pointer so every `Result<_, ProtocolError>`
        // stays cheap.
        assert!(std::mem::size_of::<ProtocolError>() <= 48);
    }

    #[test]
    fn details_flatten_into_one_object() {
        let error = ProtocolError::new(ErrorCode::AgentIdentityRequired, "Declare yourself.")
            .with_next_action("Call `context` first.")
            .with_op_index(2);
        let value = serde_json::to_value(&error).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "code": "agent_identity_required",
                "message": "Declare yourself.",
                "opIndex": 2,
                "nextAction": "Call `context` first."
            })
        );
        let back: ProtocolError = serde_json::from_value(value).unwrap();
        assert_eq!(back, error);
        let bare = serde_json::to_value(ProtocolError::new(ErrorCode::NotFound, "Gone.")).unwrap();
        assert_eq!(
            bare,
            serde_json::json!({ "code": "not_found", "message": "Gone." })
        );
    }
}
