//! Which permission each MCP tool call and live sync message needs.

use crate::{Permission, Permissions};
use delight_protocol::{ErrorCode, ProtocolError, mcp::call_mutates, sync::ClientMessage};
use serde_json::Value;

/// Who holds the permissions, so the error says what to ask for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Holder {
    /// A paired agent's credential.
    Agent,
    /// A person's browser sign-in.
    Person,
}

/// The permission an MCP tool call needs.
///
/// Restoring or recovering a checkpoint needs `restore`, exporting needs
/// `export` and rendered inspection needs `inspect`. Every other call that
/// can change the project (as [`call_mutates`] says, plus creating, renaming
/// and duplicating projects) needs `write`, and the rest need `read`.
pub fn required_for_tool(tool: &str, arguments: &Value) -> Permission {
    let action = arguments.get("action").and_then(Value::as_str);
    match tool {
        "export" => Permission::Export,
        "inspect" => Permission::Inspect,
        "project" => match action {
            Some("create" | "rename" | "duplicate") => Permission::Write,
            Some("exportCopy") => Permission::Export,
            _ => Permission::Read,
        },
        "checkpoint" => match action {
            Some("restore" | "recover") => Permission::Restore,
            Some("create" | "delete") => Permission::Write,
            _ => Permission::Read,
        },
        _ if call_mutates(tool, arguments) => Permission::Write,
        _ => Permission::Read,
    }
}

/// The permission a live sync message needs, or `None` for messages that
/// only manage the connection (`hello`, `unsubscribe`, `ping`).
pub fn required_for_sync(message: &ClientMessage) -> Option<Permission> {
    match message {
        ClientMessage::Subscribe(_) | ClientMessage::Resync(_) => Some(Permission::Subscribe),
        ClientMessage::Write(_) => Some(Permission::Write),
        ClientMessage::Presence(_) => Some(Permission::Read),
        ClientMessage::Hello(_) | ClientMessage::Unsubscribe(_) | ClientMessage::Ping(_) => None,
    }
}

/// Refuses with `permission_denied` unless `granted` holds `needed`. `what`
/// names the refused step, such as `checkpoint restore`.
pub fn check(
    granted: Permissions,
    needed: Permission,
    what: &str,
    holder: Holder,
) -> Result<(), ProtocolError> {
    if granted.contains(needed) {
        return Ok(());
    }
    let (subject, next) = match holder {
        Holder::Agent => (
            "This agent's credential",
            format!(
                "Leave this step to the person, or ask them to pair this agent again with the \
                 {needed} permission."
            ),
        ),
        Holder::Person => (
            "Your sign-in",
            format!("Ask whoever runs Delight for a sign-in link with the {needed} permission."),
        ),
    };
    Err(ProtocolError::new(
        ErrorCode::PermissionDenied,
        format!(
            "{subject} can't {}: `{what}` needs the {needed} permission, and it has {granted}.",
            needed.describe()
        ),
    )
    .with_next_action(next))
}

/// Checks an agent's MCP tool call.
pub fn check_tool(
    granted: Permissions,
    tool: &str,
    arguments: &Value,
) -> Result<(), ProtocolError> {
    let needed = required_for_tool(tool, arguments);
    if granted.contains(needed) {
        return Ok(());
    }
    let what = match arguments.get("action").and_then(Value::as_str) {
        Some(action) => format!("{tool} {}", action.chars().take(32).collect::<String>()),
        None => tool.to_string(),
    };
    check(granted, needed, &what, Holder::Agent)
}

/// Checks a live sync message from a person's editor.
pub fn check_sync(granted: Permissions, message: &ClientMessage) -> Result<(), ProtocolError> {
    let Some(needed) = required_for_sync(message) else {
        return Ok(());
    };
    let what = match message {
        ClientMessage::Subscribe(_) => "subscribe",
        ClientMessage::Resync(_) => "resync",
        ClientMessage::Write(_) => "write",
        ClientMessage::Presence(_) => "presence",
        ClientMessage::Hello(_) | ClientMessage::Unsubscribe(_) | ClientMessage::Ping(_) => "",
    };
    check(granted, needed, what, Holder::Person)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn needs(tool: &str, arguments: Value) -> Permission {
        required_for_tool(tool, &arguments)
    }

    #[test]
    fn every_tool_maps_to_a_permission() {
        assert_eq!(needs("context", json!({})), Permission::Read);
        assert_eq!(needs("read", json!({})), Permission::Read);
        assert_eq!(needs("canvas", json!({ "ops": [] })), Permission::Read);
        assert_eq!(needs("canvas", json!({ "ops": [{}] })), Permission::Write);
        assert_eq!(needs("write", json!({})), Permission::Write);
        assert_eq!(
            needs("tokens", json!({ "action": "list" })),
            Permission::Read
        );
        assert_eq!(
            needs("tokens", json!({ "action": "apply" })),
            Permission::Write
        );
        assert_eq!(
            needs("assets", json!({ "action": "upload" })),
            Permission::Write
        );
        assert_eq!(needs("lint", json!({ "action": "run" })), Permission::Read);
        assert_eq!(
            needs("lint", json!({ "action": "applyFix" })),
            Permission::Write
        );
        assert_eq!(
            needs("history", json!({ "action": "undo" })),
            Permission::Write
        );
        assert_eq!(
            needs("inspect", json!({ "kind": "screenshot" })),
            Permission::Inspect
        );
        assert_eq!(
            needs("export", json!({ "kind": "tsx" })),
            Permission::Export
        );
        assert_eq!(
            needs("project", json!({ "action": "list" })),
            Permission::Read
        );
        assert_eq!(
            needs("project", json!({ "action": "create" })),
            Permission::Write
        );
        assert_eq!(
            needs("project", json!({ "action": "exportCopy" })),
            Permission::Export
        );
        assert_eq!(
            needs("checkpoint", json!({ "action": "list" })),
            Permission::Read
        );
        assert_eq!(
            needs("checkpoint", json!({ "action": "planRestore" })),
            Permission::Read
        );
        assert_eq!(
            needs("checkpoint", json!({ "action": "create" })),
            Permission::Write
        );
        assert_eq!(
            needs("checkpoint", json!({ "action": "restore" })),
            Permission::Restore
        );
        assert_eq!(
            needs("checkpoint", json!({ "action": "recover" })),
            Permission::Restore
        );
    }

    #[test]
    fn restore_without_the_permission_is_denied() {
        let granted = Permissions::all().without(Permission::Restore);
        let error = check_tool(granted, "checkpoint", &json!({ "action": "restore" })).unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied);
        assert!(
            error.message.contains("checkpoint restore"),
            "{}",
            error.message
        );
        assert!(
            error.message.contains("restore permission"),
            "{}",
            error.message
        );
        assert!(error.details.next_action.is_some());
        assert!(check_tool(granted, "checkpoint", &json!({ "action": "create" })).is_ok());
        assert!(
            check_tool(
                Permissions::all(),
                "checkpoint",
                &json!({ "action": "restore" })
            )
            .is_ok()
        );
    }

    #[test]
    fn read_only_credentials_read_but_never_change() {
        let granted = Permissions::read_only();
        assert!(check_tool(granted, "find", &json!({ "query": "Button" })).is_ok());
        assert!(check_tool(granted, "write", &json!({})).is_err());
        assert!(check_tool(granted, "inspect", &json!({})).is_err());
        assert!(check_tool(granted, "export", &json!({})).is_err());
    }

    #[test]
    fn sync_messages_need_their_permissions() {
        let subscribe: ClientMessage = serde_json::from_value(json!({
            "type": "subscribe",
            "requestId": "r1",
            "subscription": { "kind": "outline", "projectId": "prj_0193f2a4c1d27b3e" }
        }))
        .unwrap();
        let ping: ClientMessage =
            serde_json::from_value(json!({ "type": "ping", "t": 1 })).unwrap();
        assert_eq!(required_for_sync(&subscribe), Some(Permission::Subscribe));
        assert_eq!(required_for_sync(&ping), None);
        let read = Permissions::of(&[]);
        let error = check_sync(read, &subscribe).unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied);
        assert!(
            error.message.starts_with("Your sign-in"),
            "{}",
            error.message
        );
        assert!(check_sync(Permissions::read_only(), &subscribe).is_ok());
        assert!(check_sync(read, &ping).is_ok());
    }
}
