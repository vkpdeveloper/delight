//! Typed identifiers.
//!
//! Every stored entity has an opaque string ID made of a type prefix, an
//! underscore and 8 to 64 ASCII letters or digits, for example
//! `n_0193f2a4c1d27b3e9a5f6c7d8e9f0a1b`. IDs never change for the life of
//! the entity: renaming, moving or restyling keeps them. Duplicating creates
//! new IDs. Clients may choose IDs for new entities (the editor does, for
//! optimistic inserts); the runtime rejects an ID that is malformed or
//! already used.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::fmt;

/// A document or library revision. Increases by one per committed change to
/// its scope.
pub type Revision = u64;

/// The project generation. Advances when a checkpoint is restored, which
/// invalidates every outstanding write made against the old generation.
pub type Generation = u64;

/// Why a string is not a valid ID.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdError {
    pub expected_prefix: &'static str,
    pub value: String,
}

impl fmt::Display for IdError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "`{}` is not a valid ID: expected `{}_` followed by 8 to 64 letters or digits",
            self.value, self.expected_prefix
        )
    }
}

impl std::error::Error for IdError {}

/// Makes a new random, time-ordered ID body (32 lowercase hex characters).
pub fn new_id_body() -> String {
    uuid::Uuid::now_v7().simple().to_string()
}

/// Checks that `value` is `prefix` + `_` + 8 to 64 ASCII alphanumerics.
pub fn validate_id(prefix: &'static str, value: &str) -> Result<(), IdError> {
    let valid = value
        .strip_prefix(prefix)
        .and_then(|rest| rest.strip_prefix('_'))
        .is_some_and(|body| {
            (8..=64).contains(&body.len()) && body.bytes().all(|b| b.is_ascii_alphanumeric())
        });
    if valid {
        Ok(())
    } else {
        Err(IdError {
            expected_prefix: prefix,
            value: value.to_owned(),
        })
    }
}

macro_rules! id_type {
    ($(#[$meta:meta])* $name:ident, $prefix:literal) => {
        $(#[$meta])*
        #[derive(
            Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
        )]
        #[serde(transparent)]
        pub struct $name(pub String);

        impl $name {
            /// The prefix every ID of this type starts with.
            pub const PREFIX: &'static str = $prefix;

            /// Makes a new random ID.
            pub fn generate() -> Self {
                Self(format!("{}_{}", $prefix, new_id_body()))
            }

            /// Parses and validates an ID.
            pub fn parse(value: &str) -> Result<Self, IdError> {
                validate_id($prefix, value).map(|()| Self(value.to_owned()))
            }

            /// Whether this ID is well formed.
            pub fn is_valid(&self) -> bool {
                validate_id($prefix, &self.0).is_ok()
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    };
}

id_type!(
    /// A project, which is one `.delight` file.
    ProjectId,
    "prj"
);
id_type!(
    /// A page: a named canvas inside a project.
    PageId,
    "pg"
);
id_type!(
    /// An artboard: a bounded design on a page.
    ArtboardId,
    "ab"
);
id_type!(
    /// A layer inside an artboard.
    NodeId,
    "n"
);
id_type!(
    /// A component definition in the project library.
    ComponentId,
    "cmp"
);
id_type!(
    /// A collection of variables that share a set of modes.
    CollectionId,
    "col"
);
id_type!(
    /// A mode of a collection, such as Light, Dark or Compact.
    ModeId,
    "mode"
);
id_type!(
    /// A variable (primitive, semantic or component token).
    VariableId,
    "var"
);
id_type!(
    /// An image or font stored in the project.
    AssetId,
    "ast"
);
id_type!(
    /// A named or automatic checkpoint.
    CheckpointId,
    "cp"
);
id_type!(
    /// A finding in the issue list.
    IssueId,
    "iss"
);
id_type!(
    /// A recorded exception to a rule.
    ExceptionId,
    "exc"
);
id_type!(
    /// A person, agent or system process that changes a project.
    ActorId,
    "act"
);
id_type!(
    /// One agent connection (one MCP session).
    AgentSessionId,
    "ses"
);
id_type!(
    /// A live sync subscription.
    SubscriptionId,
    "sub"
);

/// A client-chosen idempotency key for one write batch.
///
/// 1 to 128 characters from `A-Z a-z 0-9 . _ : -`. Retrying a batch with the
/// same operation ID and the same content returns the original result once;
/// reusing it with different content is rejected with
/// `operation_id_reused`.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(transparent)]
pub struct OperationId(pub String);

impl OperationId {
    pub const MAX_LEN: usize = 128;

    /// Makes a new random operation ID.
    pub fn generate() -> Self {
        Self(format!("op_{}", new_id_body()))
    }

    /// Whether this operation ID is well formed.
    pub fn is_valid(&self) -> bool {
        !self.0.is_empty()
            && self.0.len() <= Self::MAX_LEN
            && self
                .0
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for OperationId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_ids_are_valid() {
        let id = NodeId::generate();
        assert!(id.as_str().starts_with("n_"));
        assert!(id.is_valid());
        assert!(NodeId::parse(id.as_str()).is_ok());
        assert!(OperationId::generate().is_valid());
    }

    #[test]
    fn rejects_malformed_ids() {
        assert!(NodeId::parse("n_short").is_err());
        assert!(NodeId::parse("ab_0123456789").is_err());
        assert!(NodeId::parse("n_0123456789-").is_err());
        assert!(NodeId::parse(&format!("n_{}", "a".repeat(65))).is_err());
        assert!(!OperationId(String::new()).is_valid());
        assert!(!OperationId("has space".into()).is_valid());
    }
}
