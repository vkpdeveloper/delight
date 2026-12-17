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
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolError {
    pub code: ErrorCode,
    pub message: String,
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
            op_index: None,
            path: None,
            line: None,
            column: None,
            snippet: None,
            next_action: None,
            current: None,
            retry_after_ms: None,
        }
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
