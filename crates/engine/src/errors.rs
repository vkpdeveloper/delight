//! Small helpers for building precise refusals.

use delight_protocol::{ErrorCode, ProtocolError};

pub(crate) type Result<T> = std::result::Result<T, ProtocolError>;

/// An error with a path to the offending value.
pub(crate) fn at(
    code: ErrorCode,
    path: impl Into<String>,
    message: impl Into<String>,
) -> ProtocolError {
    let path = path.into();
    let error = ProtocolError::new(code, message);
    if path.is_empty() {
        error
    } else {
        error.with_path(path)
    }
}

pub(crate) fn invalid_op(path: impl Into<String>, message: impl Into<String>) -> ProtocolError {
    at(ErrorCode::InvalidOp, path, message)
}

pub(crate) fn not_found(path: impl Into<String>, message: impl Into<String>) -> ProtocolError {
    at(ErrorCode::NotFound, path, message)
}

pub(crate) fn locked(path: impl Into<String>, message: impl Into<String>) -> ProtocolError {
    at(ErrorCode::Locked, path, message)
        .with_next_action("Unlock it first, or leave it out of the batch.")
}

pub(crate) fn internal(message: impl Into<String>) -> ProtocolError {
    ProtocolError::new(ErrorCode::Internal, message)
}

/// Joins two path segments: `join("nodes[0]", "props.gap")` is
/// `nodes[0].props.gap`; an empty side is left out.
pub(crate) fn join(prefix: &str, rest: &str) -> String {
    match (prefix.is_empty(), rest.is_empty()) {
        (true, _) => rest.to_owned(),
        (_, true) => prefix.to_owned(),
        _ => format!("{prefix}.{rest}"),
    }
}

/// Puts an op's position on an error raised while applying it: `opIndex`,
/// and `ops[i].` in front of its path unless the path points into
/// `expect`.
pub(crate) fn in_op(mut error: ProtocolError, index: usize) -> ProtocolError {
    let index_u32 = u32::try_from(index).unwrap_or(u32::MAX);
    if error.details.op_index.is_none() {
        error.details.op_index = Some(index_u32);
    }
    let prefix = format!("ops[{index}]");
    error.details.path = match error.details.path.take() {
        Some(path) if path.starts_with("expect") || path.starts_with("ops[") => Some(path),
        Some(path) if !path.is_empty() => Some(join(&prefix, &path)),
        _ => Some(prefix),
    };
    error
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefixes_paths_with_the_op() {
        let error = in_op(invalid_op("nodes[0].props.gap", "Bad."), 3);
        assert_eq!(error.details.op_index, Some(3));
        assert_eq!(
            error.details.path.as_deref(),
            Some("ops[3].nodes[0].props.gap")
        );

        let error = in_op(
            at(ErrorCode::InvalidRequest, "expect.artboards", "Missing."),
            1,
        );
        assert_eq!(error.details.path.as_deref(), Some("expect.artboards"));

        let error = in_op(internal("Oops."), 0);
        assert_eq!(error.details.path.as_deref(), Some("ops[0]"));
    }
}
