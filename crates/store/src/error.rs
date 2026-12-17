//! Store errors are [`ProtocolError`]s, so the runtime can hand them to
//! agents and the editor unchanged.

use delight_protocol::{ErrorCode, ProtocolError};
use std::fmt;

/// An error from the store. Boxed so results stay small.
#[derive(Clone, Debug, PartialEq)]
pub struct StoreError(Box<ProtocolError>);

/// The store's result type.
pub type Result<T, E = StoreError> = std::result::Result<T, E>;

impl StoreError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self(Box::new(ProtocolError::new(code, message)))
    }

    /// Adds what the caller should do next.
    #[must_use]
    pub fn with_next_action(mut self, next_action: impl Into<String>) -> Self {
        self.0.details.next_action = Some(next_action.into());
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

    pub(crate) fn protocol_mut(&mut self) -> &mut ProtocolError {
        &mut self.0
    }
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl std::error::Error for StoreError {}

impl From<ProtocolError> for StoreError {
    fn from(error: ProtocolError) -> Self {
        Self(Box::new(error))
    }
}

impl From<StoreError> for ProtocolError {
    fn from(error: StoreError) -> Self {
        error.into_protocol()
    }
}

const KEEP_INPUT: &str =
    "Nothing was saved and the pending input is kept; retry once the cause is fixed.";

impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode as Sqlite;
        let Some(code) = error.sqlite_error_code() else {
            return Self::new(ErrorCode::Internal, format!("storage error: {error}"));
        };
        match code {
            Sqlite::DiskFull => Self::new(
                ErrorCode::DiskFull,
                format!("the disk holding the .delight file is full: {error}"),
            )
            .with_next_action(format!("Free disk space. {KEEP_INPUT}")),
            Sqlite::ReadOnly | Sqlite::PermissionDenied => Self::new(
                ErrorCode::PermissionDenied,
                format!("the .delight file cannot be written: {error}"),
            )
            .with_next_action(format!(
                "Give the runtime write access to the file and its folder. {KEEP_INPUT}"
            )),
            Sqlite::DatabaseCorrupt => Self::new(
                ErrorCode::IntegrityFailed,
                format!("the .delight file is damaged: {error}"),
            )
            .with_next_action(
                "Keep the original and recover it into a new file with Store::recover.",
            ),
            Sqlite::NotADatabase => Self::new(
                ErrorCode::UnsupportedFormat,
                format!("this is not a .delight file: {error}"),
            ),
            Sqlite::DatabaseBusy | Sqlite::DatabaseLocked => Self::new(
                ErrorCode::Locked,
                format!("the .delight file is busy: {error}"),
            )
            .with_next_action(format!("Retry shortly. {KEEP_INPUT}")),
            Sqlite::SystemIoFailure | Sqlite::CannotOpen | Sqlite::NoLargeFileSupport => Self::new(
                ErrorCode::Io,
                format!("could not read or write the file: {error}"),
            )
            .with_next_action(KEEP_INPUT),
            Sqlite::ConstraintViolation => Self::new(
                ErrorCode::InvalidRequest,
                format!("the changes break a stored constraint: {error}"),
            )
            .with_next_action("Nothing was saved. Read the current state and rebuild the change."),
            _ => Self::new(ErrorCode::Internal, format!("storage error: {error}")),
        }
    }
}

impl From<serde_json::Error> for StoreError {
    fn from(error: serde_json::Error) -> Self {
        Self::new(
            ErrorCode::Internal,
            format!("a stored record could not be encoded or decoded: {error}"),
        )
    }
}

impl From<std::io::Error> for StoreError {
    fn from(error: std::io::Error) -> Self {
        use std::io::ErrorKind;
        match error.kind() {
            ErrorKind::StorageFull => Self::new(ErrorCode::DiskFull, format!("disk full: {error}"))
                .with_next_action(format!("Free disk space. {KEEP_INPUT}")),
            ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => Self::new(
                ErrorCode::PermissionDenied,
                format!("permission denied: {error}"),
            )
            .with_next_action(KEEP_INPUT),
            _ => Self::new(ErrorCode::Io, format!("file error: {error}"))
                .with_next_action(KEEP_INPUT),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_sqlite_failures_to_protocol_codes() {
        let full = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL),
            None,
        );
        let error = StoreError::from(full);
        assert_eq!(error.code(), ErrorCode::DiskFull);
        assert!(error.protocol().details.next_action.is_some());

        let not_db = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_NOTADB),
            None,
        );
        assert_eq!(
            StoreError::from(not_db).code(),
            ErrorCode::UnsupportedFormat
        );

        let readonly = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_READONLY),
            None,
        );
        assert_eq!(
            StoreError::from(readonly).code(),
            ErrorCode::PermissionDenied
        );
    }

    #[test]
    fn stays_small() {
        assert_eq!(
            std::mem::size_of::<StoreError>(),
            std::mem::size_of::<usize>()
        );
    }
}
