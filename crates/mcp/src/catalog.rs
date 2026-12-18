//! The tool list as MCP `tools/list` returns it.
//!
//! Names, descriptions and schemas come from the contract crate. This module
//! adds the MCP annotations and one example call per tool, written against
//! the seeded Atom project so an agent can copy it and see it work.

use delight_protocol::mcp::tools;
use serde_json::{Value, json};

/// Tools whose calls can remove or replace content.
const DESTRUCTIVE: [&str; 8] = [
    "project",
    "canvas",
    "write",
    "tokens",
    "components",
    "assets",
    "history",
    "checkpoint",
];

/// Every tool as a `tools/list` entry: name, title, description with an
/// example, input and output schemas, and annotations.
pub fn list_tools() -> Vec<Value> {
    tools()
        .into_iter()
        .map(|tool| {
            let description = match tool_example(tool.name) {
                Some(example) => format!("{}\n\nExample arguments: {example}", tool.description),
                None => tool.description.to_owned(),
            };
            json!({
                "name": tool.name,
                "title": tool.title,
                "description": description,
                "inputSchema": tool.input_schema,
                "outputSchema": tool.output_schema,
                "annotations": {
                    "title": tool.title,
                    "readOnlyHint": !tool.mutates,
                    "destructiveHint": tool.mutates && DESTRUCTIVE.contains(&tool.name),
                    "openWorldHint": false,
                },
            })
        })
        .collect()
}

/// One example call for `name`, or `None` for an unknown tool.
pub fn tool_example(name: &str) -> Option<Value> {
    let project = "prj_atom0000001";
    let example = match name {
        "project" => json!({ "action": "list" }),
        "context" => json!({
            "projectId": project,
            "agent": { "model": "gpt-6.3-astra", "reasoningEffort": "high" },
        }),
        "selection" => json!({ "projectId": project }),
        "find" => json!({ "projectId": project, "query": "Profile", "kinds": ["artboard"] }),
        "read" => json!({
            "projectId": project,
            "artboardId": "ab_profile0001",
            "format": "tsx",
            "depth": 3,
        }),
        "canvas" => json!({
            "projectId": project,
            "ops": [{
                "op": "duplicateArtboard",
                "artboardId": "ab_profile0001",
                "pageId": "pg_billing0001",
                "name": "Billing",
            }],
            "operationId": "op_dup_profile",
            "expect": { "generation": 0, "document": 4 },
        }),
        "write" => json!({
            "projectId": project,
            "operationId": "op_7f3a",
            "expect": { "generation": 0, "artboards": { "ab_profile0001": 3 } },
            "ops": [{
                "op": "patchNode",
                "nodeId": "n_button000001",
                "set": { "fill": { "kind": "token", "variableId": "var_primary001" } },
            }],
        }),
        "tokens" => json!({
            "action": "resolve",
            "projectId": project,
            "variableId": "var_primary001",
            "modes": { "col_theme00001": "mode_dark00001" },
        }),
        "components" => json!({ "action": "list", "projectId": project, "query": "button" }),
        "assets" => json!({
            "action": "upload",
            "projectId": project,
            "name": "avatar.png",
            "mime": "image/png",
            "dataBase64": "iVBORw0KGgo=",
            "operationId": "op_upload_avatar",
            "expect": { "generation": 0, "library": 2 },
        }),
        "inspect" => json!({
            "projectId": project,
            "artboardId": "ab_profile0001",
            "widths": [390, 1440],
            "modes": [
                { "col_theme00001": "mode_light0001" },
                { "col_theme00001": "mode_dark00001" },
            ],
        }),
        "lint" => json!({
            "action": "list",
            "projectId": project,
            "filter": { "severity": "blocking", "status": "open" },
        }),
        "history" => json!({ "action": "list", "projectId": project, "limit": 20 }),
        "checkpoint" => json!({
            "action": "create",
            "projectId": project,
            "name": "Billing approved",
            "operationId": "op_cp_billing",
        }),
        "export" => {
            json!({ "projectId": project, "kind": "react", "artboardId": "ab_profile0001" })
        }
        _ => return None,
    };
    Some(example)
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::mcp::TOOL_NAMES;

    #[test]
    fn every_tool_is_listed_with_an_example() {
        let listed = list_tools();
        assert_eq!(listed.len(), TOOL_NAMES.len());
        for (entry, name) in listed.iter().zip(TOOL_NAMES) {
            assert_eq!(entry["name"], name);
            assert!(tool_example(name).is_some(), "{name} has no example");
            assert!(
                entry["description"]
                    .as_str()
                    .is_some_and(|text| text.contains("Example arguments:"))
            );
            assert!(entry["inputSchema"].is_object());
        }
        assert!(tool_example("paint").is_none());
    }
}
