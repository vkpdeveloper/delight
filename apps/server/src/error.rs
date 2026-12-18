//! Errors for the HTTP API, MCP and the live channel.
//!
//! Every failure is a [`ProtocolError`] from the shared contracts, with its
//! stable snake_case code. [`Error`] wraps one so it can be returned from axum
//! handlers, which answer `{"error": ProtocolError}` with a matching status.

use axum::{
    Json,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
pub use delight_protocol::{ErrorCode, ProtocolError};
use serde_json::json;
use std::fmt;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, Clone, PartialEq)]
pub struct Error(pub ProtocolError);

impl Error {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self(ProtocolError::new(code, message))
    }

    /// The request doesn't match what the endpoint takes.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidRequest, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Internal, message)
    }

    /// What the caller should do next, for agents.
    pub fn next(mut self, action: impl Into<String>) -> Self {
        self.0 = self.0.with_next_action(action);
        self
    }

    pub fn retry_after(mut self, millis: u64) -> Self {
        self.0 = self.0.with_retry_after_ms(millis);
        self
    }

    pub fn code(&self) -> ErrorCode {
        self.0.code
    }

    pub fn message(&self) -> &str {
        &self.0.message
    }

    pub fn io(err: std::io::Error, what: &str) -> Self {
        match err.kind() {
            std::io::ErrorKind::NotFound => {
                Self::new(ErrorCode::NotFound, format!("{what} was not found."))
            }
            std::io::ErrorKind::PermissionDenied => Self::new(
                ErrorCode::PermissionDenied,
                format!("Delight doesn't have permission to use {what}."),
            ),
            std::io::ErrorKind::AlreadyExists => {
                Self::new(ErrorCode::Conflict, format!("{what} already exists."))
            }
            std::io::ErrorKind::StorageFull => Self::new(
                ErrorCode::DiskFull,
                format!("There's no space left to save {what}."),
            ),
            _ => Self::new(ErrorCode::Io, format!("Couldn't use {what}: {err}")),
        }
    }

    pub fn status(&self) -> StatusCode {
        status(self.0.code)
    }
}

/// The HTTP status for an error code.
pub fn status(code: ErrorCode) -> StatusCode {
    match code {
        ErrorCode::Unauthorized => StatusCode::UNAUTHORIZED,
        ErrorCode::PermissionDenied | ErrorCode::AgentIdentityRequired => StatusCode::FORBIDDEN,
        ErrorCode::NotFound | ErrorCode::ProjectNotOpen => StatusCode::NOT_FOUND,
        ErrorCode::PayloadTooLarge => StatusCode::PAYLOAD_TOO_LARGE,
        ErrorCode::Locked
        | ErrorCode::StaleRevision
        | ErrorCode::StaleGeneration
        | ErrorCode::OperationIdReused
        | ErrorCode::Conflict
        | ErrorCode::ReferencedByOthers
        | ErrorCode::MigrationRequired => StatusCode::CONFLICT,
        ErrorCode::PolicyBlocked
        | ErrorCode::UnsupportedFormat
        | ErrorCode::NewerFormat
        | ErrorCode::IntegrityFailed => StatusCode::UNPROCESSABLE_ENTITY,
        ErrorCode::RateLimited | ErrorCode::QueueFull => StatusCode::TOO_MANY_REQUESTS,
        ErrorCode::RenderUnavailable | ErrorCode::LintUnavailable => {
            StatusCode::SERVICE_UNAVAILABLE
        }
        ErrorCode::DiskFull => StatusCode::INSUFFICIENT_STORAGE,
        ErrorCode::Io | ErrorCode::Internal => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::BAD_REQUEST,
    }
}

/// The snake_case name of a code, as it appears on the wire.
pub fn code_name(code: ErrorCode) -> String {
    serde_json::to_value(code)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_else(|| "internal".into())
}

impl From<ProtocolError> for Error {
    fn from(err: ProtocolError) -> Self {
        Self(err)
    }
}

impl From<Error> for ProtocolError {
    fn from(err: Error) -> Self {
        err.0
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", code_name(self.0.code), self.0.message)
    }
}

impl std::error::Error for Error {}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let retry = self.0.details.retry_after_ms;
        let mut response = (self.status(), Json(json!({ "error": self.0 }))).into_response();
        if let Some(ms) = retry
            && let Ok(value) = HeaderValue::from_str(&ms.div_ceil(1000).max(1).to_string())
        {
            response.headers_mut().insert(header::RETRY_AFTER, value);
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_codes_to_statuses_and_names() {
        assert_eq!(status(ErrorCode::StaleRevision), StatusCode::CONFLICT);
        assert_eq!(status(ErrorCode::InvalidOp), StatusCode::BAD_REQUEST);
        assert_eq!(status(ErrorCode::QueueFull), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(
            code_name(ErrorCode::OperationIdReused),
            "operation_id_reused"
        );
        let err = Error::new(ErrorCode::RateLimited, "Slow down.").retry_after(1500);
        assert_eq!(err.0.details.retry_after_ms, Some(1500));
        assert_eq!(err.to_string(), "rate_limited: Slow down.");
    }
}
