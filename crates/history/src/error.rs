//! Errors from history operations.

use delight_protocol::{CurrentRevisions, ErrorCode, ProtocolError};
use std::fmt;

/// An error from this crate. It wraps a boxed [`ProtocolError`], so it can go
/// straight back to an MCP caller or the editor, while staying small enough
/// to return by value.
#[derive(Clone, Debug, PartialEq)]
pub struct HistoryError(Box<ProtocolError>);

/// The result of a history operation.
pub type Result<T, E = HistoryError> = std::result::Result<T, E>;

impl HistoryError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self(Box::new(ProtocolError::new(code, message)))
    }

    /// The target does not exist.
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::NotFound, message)
    }

    /// The request is malformed.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidRequest, message)
    }

    /// Stored content is missing or does not match its address.
    pub fn integrity(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::IntegrityFailed, message)
    }

    /// Anything else.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Internal, message)
    }

    /// Adds the path to the offending value.
    pub fn with_path(mut self, path: impl Into<String>) -> Self {
        self.0.details.path = Some(path.into());
        self
    }

    /// Adds what to do next, in one sentence.
    pub fn with_next_action(mut self, next_action: impl Into<String>) -> Self {
        self.0.details.next_action = Some(next_action.into());
        self
    }

    /// Adds the project's current revisions.
    pub fn with_current(mut self, current: CurrentRevisions) -> Self {
        self.0.details.current = Some(current);
        self
    }

    pub fn code(&self) -> ErrorCode {
        self.0.code
    }

    pub fn protocol(&self) -> &ProtocolError {
        &self.0
    }

    pub fn into_protocol(self) -> ProtocolError {
        *self.0
    }
}

impl From<ProtocolError> for HistoryError {
    fn from(error: ProtocolError) -> Self {
        Self(Box::new(error))
    }
}

impl From<HistoryError> for ProtocolError {
    fn from(error: HistoryError) -> Self {
        error.into_protocol()
    }
}

impl fmt::Display for HistoryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.0, f)
    }
}

impl std::error::Error for HistoryError {}
