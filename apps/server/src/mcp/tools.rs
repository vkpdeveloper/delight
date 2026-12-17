//! The fifteen Delight tools: names, descriptions, input schemas and which
//! actions change the document. The runtime checks the shared envelope
//! (`project`, and `scope`, `revision` and `operationId` on changes); the
//! document engine validates everything else.

use serde_json::{Map, Value, json};

/// How to tell whether a call changes the document.
#[derive(Debug, Clone, Copy)]
pub enum Mutation {
    Never,
    Always,
    /// Changes the document when `action` is one of these.
    Actions(&'static [&'static str]),
}

pub struct Tool {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub mutation: Mutation,
    /// Whether the runtime answers it itself instead of the document engine.
    pub runtime: bool,
    /// The default for `action` when it's left out.
    pub default_action: Option<&'static str>,
    properties: fn() -> Value,
    required: &'static [&'static str],
    actions: &'static [&'static str],
}

impl Tool {
    pub fn mutates(&self, args: &Value) -> bool {
        match self.mutation {
            Mutation::Never => false,
            Mutation::Always => true,
            Mutation::Actions(actions) => {
                let action = args
                    .get("action")
                    .and_then(Value::as_str)
                    .or(self.default_action)
                    .unwrap_or_default();
                actions.contains(&action)
            }
        }
    }

    pub fn needs_project(&self) -> bool {
        self.name != "project"
    }

    pub fn actions(&self) -> &'static [&'static str] {
        self.actions
    }

    pub fn spec(&self) -> Value {
        let mut properties = match (self.properties)() {
            Value::Object(map) => map,
            _ => Map::new(),
        };
        let mut required: Vec<&str> = self.required.to_vec();
        if self.needs_project() {
            properties.insert(
                "project".into(),
                json!({ "type": "string", "description": "Project ID or file name, from the project tool." }),
            );
            required.insert(0, "project");
        }
        if !self.actions.is_empty() {
            properties.insert(
                "action".into(),
                json!({ "type": "string", "enum": self.actions }),
            );
            if self.default_action.is_none() {
                required.push("action");
            }
        }
        if !matches!(self.mutation, Mutation::Never) {
            let when = match self.mutation {
                Mutation::Actions(_) => " Required when the action changes the document.",
                _ => "",
            };
            properties.insert(
                "scope".into(),
                json!({
                    "type": "string",
                    "description": format!("What the change may touch: \"artboard:<id>\", \"page:<id>\", \"library\" or \"project\". Keep it as narrow as the change.{when}"),
                }),
            );
            properties.insert(
                "revision".into(),
                json!({
                    "type": "integer",
                    "minimum": 0,
                    "description": format!("The scope's revision you last read. A stale revision fails with stale_revision and changes nothing.{when}"),
                }),
            );
            properties.insert(
                "operationId".into(),
                json!({
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 128,
                    "description": format!("A new unique ID for this change. Retrying with the same ID and arguments returns the first result instead of applying it twice.{when}"),
                }),
            );
            if matches!(self.mutation, Mutation::Always) {
                required.extend(["scope", "revision", "operationId"]);
            }
        }
        let read_only = matches!(self.mutation, Mutation::Never);
        json!({
            "name": self.name,
            "title": self.title,
            "description": self.description,
            "inputSchema": {
                "type": "object",
                "properties": properties,
                "required": required,
            },
            "annotations": {
                "title": self.title,
                "readOnlyHint": read_only,
                "destructiveHint": !read_only,
                "idempotentHint": read_only,
                "openWorldHint": false,
            },
        })
    }
}

fn no_properties() -> Value {
    json!({})
}

fn project_properties() -> Value {
    json!({
        "project": { "type": "string", "description": "Project ID or file name, for info." },
        "name": { "type": "string", "description": "Name for a new project." },
    })
}

fn context_properties() -> Value {
    json!({
        "agent": {
            "type": "object",
            "description": "Who you are, shown to people next to your cursor. Pass it on your first call.",
            "properties": {
                "model": { "type": "string", "description": "Your exact model ID." },
                "reasoning": { "type": "string", "description": "Your reasoning effort, such as low, medium or high." },
                "name": { "type": "string", "description": "A short display name, if you want one." },
            },
        },
    })
}

fn find_properties() -> Value {
    json!({
        "query": { "type": "string", "description": "Words to match in names and text." },
        "kind": { "type": "string", "description": "Only nodes of this kind." },
        "artboard": { "type": "string" },
        "limit": { "type": "integer", "minimum": 1, "maximum": 500 },
        "cursor": { "type": "string" },
    })
}

fn read_properties() -> Value {
    json!({
        "artboard": { "type": "string", "description": "Artboard ID to read." },
        "node": { "type": "string", "description": "Node ID to read instead of a whole artboard." },
        "depth": { "type": "integer", "minimum": 0, "maximum": 32 },
        "limit": { "type": "integer", "minimum": 1, "maximum": 5000, "description": "Most nodes to return." },
    })
}

fn canvas_properties() -> Value {
    json!({
        "artboard": { "type": "string" },
        "page": { "type": "string" },
        "name": { "type": "string" },
        "frame": { "type": "object", "description": "x, y, width and height on the canvas." },
        "preset": { "type": "string", "description": "A device preset, such as desktop or mobile." },
    })
}

fn write_properties() -> Value {
    json!({
        "ops": {
            "type": "array",
            "minItems": 1,
            "maxItems": 2000,
            "description": "Changes applied together or not at all.",
            "items": {
                "type": "object",
                "properties": {
                    "op": { "type": "string", "enum": ["insert", "patch", "move", "delete"] },
                    "id": { "type": "string" },
                    "parent": { "type": "string" },
                    "index": { "type": "integer", "minimum": 0 },
                    "node": { "type": "object" },
                    "props": { "type": "object" },
                    "name": { "type": "string" },
                },
                "required": ["op"],
            },
        },
        "dryRun": { "type": "boolean", "description": "Check the change without saving it." },
    })
}

fn tokens_properties() -> Value {
    json!({
        "names": { "type": "array", "items": { "type": "string" } },
        "mode": { "type": "string" },
        "values": { "type": "object", "description": "Token names and values to set." },
    })
}

fn components_properties() -> Value {
    json!({
        "component": { "type": "string" },
        "query": { "type": "string" },
        "definition": { "type": "object" },
    })
}

fn assets_properties() -> Value {
    json!({
        "asset": { "type": "string" },
        "name": { "type": "string" },
        "mediaType": { "type": "string" },
        "data": { "type": "string", "description": "Base64 file contents." },
    })
}

fn inspect_properties() -> Value {
    json!({
        "node": { "type": "string" },
        "mode": { "type": "string" },
        "breakpoint": { "type": "string" },
    })
}

fn lint_properties() -> Value {
    json!({
        "artboard": { "type": "string" },
        "rules": { "type": "array", "items": { "type": "string" } },
    })
}

fn history_properties() -> Value {
    json!({
        "artboard": { "type": "string" },
        "entry": { "type": "string" },
        "limit": { "type": "integer", "minimum": 1, "maximum": 500 },
    })
}

fn checkpoint_properties() -> Value {
    json!({
        "checkpoint": { "type": "string" },
        "name": { "type": "string" },
    })
}

fn export_properties() -> Value {
    json!({
        "artboard": { "type": "string" },
        "node": { "type": "string" },
        "format": { "type": "string", "enum": ["html", "tsx", "css", "json", "svg", "png"] },
        "mode": { "type": "string" },
    })
}

pub static TOOLS: [Tool; 15] = [
    Tool {
        name: "project",
        title: "Projects",
        description: "List the projects in the projects folder, get one's details, or create a new one. Start here to find a project's ID.",
        mutation: Mutation::Never,
        runtime: true,
        default_action: Some("list"),
        properties: project_properties,
        required: &[],
        actions: &["list", "info", "create"],
    },
    Tool {
        name: "context",
        title: "Project context",
        description: "A compact map of a project: pages, artboards with their revisions, tokens, components and design rules. Call it before reading or changing anything, and pass `agent` with your model and reasoning effort on the first call.",
        mutation: Mutation::Never,
        runtime: false,
        default_action: None,
        properties: context_properties,
        required: &[],
        actions: &[],
    },
    Tool {
        name: "selection",
        title: "Selection",
        description: "What the people in the editor have selected and which artboards they're looking at right now.",
        mutation: Mutation::Never,
        runtime: true,
        default_action: None,
        properties: no_properties,
        required: &[],
        actions: &[],
    },
    Tool {
        name: "find",
        title: "Find",
        description: "Search nodes by name, text or kind. Returns IDs, kinds and the artboard each is on, a page at a time.",
        mutation: Mutation::Never,
        runtime: false,
        default_action: None,
        properties: find_properties,
        required: &[],
        actions: &[],
    },
    Tool {
        name: "read",
        title: "Read",
        description: "Read an artboard or node tree with its properties and the revision to send with changes. Use depth and limit to keep results small.",
        mutation: Mutation::Never,
        runtime: false,
        default_action: None,
        properties: read_properties,
        required: &[],
        actions: &[],
    },
    Tool {
        name: "canvas",
        title: "Canvas",
        description: "Create, rename, move, resize, duplicate or delete artboards and pages.",
        mutation: Mutation::Always,
        runtime: false,
        default_action: None,
        properties: canvas_properties,
        required: &[],
        actions: &["create", "rename", "move", "resize", "duplicate", "delete"],
    },
    Tool {
        name: "write",
        title: "Write",
        description: "Change nodes with a batch of insert, patch, move and delete ops. The batch applies all at once or not at all, only inside `scope`, and only if `revision` is current.",
        mutation: Mutation::Always,
        runtime: false,
        default_action: None,
        properties: write_properties,
        required: &["ops"],
        actions: &[],
    },
    Tool {
        name: "tokens",
        title: "Tokens",
        description: "Read design tokens and their values per mode, or set and delete them in the library.",
        mutation: Mutation::Actions(&["set", "delete"]),
        runtime: false,
        default_action: Some("get"),
        properties: tokens_properties,
        required: &[],
        actions: &["get", "set", "delete"],
    },
    Tool {
        name: "components",
        title: "Components",
        description: "List, read, create, update or delete library components.",
        mutation: Mutation::Actions(&["create", "update", "delete"]),
        runtime: false,
        default_action: Some("list"),
        properties: components_properties,
        required: &[],
        actions: &["list", "get", "create", "update", "delete"],
    },
    Tool {
        name: "assets",
        title: "Assets",
        description: "List, read, add or remove images and other files stored in the project.",
        mutation: Mutation::Actions(&["add", "delete"]),
        runtime: false,
        default_action: Some("list"),
        properties: assets_properties,
        required: &[],
        actions: &["list", "get", "add", "delete"],
    },
    Tool {
        name: "inspect",
        title: "Inspect",
        description: "The computed layout and styles of one node for a mode and breakpoint.",
        mutation: Mutation::Never,
        runtime: false,
        default_action: None,
        properties: inspect_properties,
        required: &["node"],
        actions: &[],
    },
    Tool {
        name: "lint",
        title: "Lint",
        description: "Check an artboard or the project against its design rules and return issues with the nodes they're on.",
        mutation: Mutation::Never,
        runtime: false,
        default_action: None,
        properties: lint_properties,
        required: &[],
        actions: &[],
    },
    Tool {
        name: "history",
        title: "History",
        description: "List recent changes with who made them, or undo, redo or restore one.",
        mutation: Mutation::Actions(&["undo", "redo", "restore"]),
        runtime: false,
        default_action: Some("list"),
        properties: history_properties,
        required: &[],
        actions: &["list", "undo", "redo", "restore"],
    },
    Tool {
        name: "checkpoint",
        title: "Checkpoints",
        description: "List, create or restore named checkpoints of the whole project.",
        mutation: Mutation::Actions(&["create", "restore"]),
        runtime: false,
        default_action: Some("list"),
        properties: checkpoint_properties,
        required: &[],
        actions: &["list", "create", "restore"],
    },
    Tool {
        name: "export",
        title: "Export",
        description: "Export an artboard or node as HTML, TSX, CSS, JSON, SVG or PNG.",
        mutation: Mutation::Never,
        runtime: false,
        default_action: None,
        properties: export_properties,
        required: &[],
        actions: &[],
    },
];

pub fn find(name: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.name == name)
}

pub fn list() -> Vec<Value> {
    TOOLS.iter().map(Tool::spec).collect()
}

const MAX_TARGETS: usize = 16;

fn push(out: &mut Vec<String>, value: Option<&Value>) {
    if out.len() < MAX_TARGETS
        && let Some(id) = value.and_then(Value::as_str)
        && !id.is_empty()
        && id.len() <= 128
        && !out.iter().any(|t| t == id)
    {
        out.push(id.to_string());
    }
}

/// Node IDs a call is about, so the editor can move the agent's cursor there.
pub fn targets(args: &Value, result: Option<&Value>) -> Vec<String> {
    let mut out = Vec::new();
    for key in ["node", "id", "artboard", "component"] {
        push(&mut out, args.get(key));
    }
    if let Some(ops) = args.get("ops").and_then(Value::as_array) {
        for op in ops {
            push(&mut out, op.get("id"));
            push(&mut out, op.get("node").and_then(|n| n.get("id")));
            push(&mut out, op.get("parent"));
            if out.len() >= MAX_TARGETS {
                break;
            }
        }
    }
    if let Some(created) = result
        .and_then(|r| r.get("created"))
        .and_then(Value::as_array)
    {
        for id in created {
            push(&mut out, Some(id));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn has_fifteen_valid_tools() {
        let specs = list();
        assert_eq!(specs.len(), 15);
        let mut names: Vec<&str> = specs.iter().map(|s| s["name"].as_str().unwrap()).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), 15);
        for spec in &specs {
            assert_eq!(spec["inputSchema"]["type"], "object");
            assert!(spec["description"].as_str().unwrap().len() > 20);
        }
        let write = find("write").unwrap().spec();
        let required = write["inputSchema"]["required"].as_array().unwrap();
        for field in ["project", "scope", "revision", "operationId", "ops"] {
            assert!(
                required.contains(&json!(field)),
                "write should require {field}"
            );
        }
    }

    #[test]
    fn knows_which_actions_change_things() {
        let tokens = find("tokens").unwrap();
        assert!(!tokens.mutates(&json!({})));
        assert!(!tokens.mutates(&json!({ "action": "get" })));
        assert!(tokens.mutates(&json!({ "action": "set" })));
        assert!(find("write").unwrap().mutates(&json!({})));
        assert!(!find("read").unwrap().mutates(&json!({ "action": "set" })));
    }

    #[test]
    fn collects_targets() {
        let args = json!({ "ops": [
            { "op": "patch", "id": "a" },
            { "op": "insert", "parent": "ab", "node": { "id": "b" } }
        ] });
        let result = json!({ "created": ["c"] });
        assert_eq!(targets(&args, Some(&result)), vec!["a", "b", "ab", "c"]);
    }
}
