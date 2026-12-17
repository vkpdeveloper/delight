//! Golden fixtures shared with `@delight/protocol`.
//!
//! Every file in `fixtures/` except `properties.json` is
//! `{ "type": "<RustTypeName>", "value": <json> }`. The value must survive a
//! round trip through the Rust type unchanged (numbers are compared as
//! floats), so it is exactly what the runtime would send. The TypeScript
//! suite parses the same files with its zod schemas, which keeps the two
//! sides in step. `properties.json` is the serialized property registry.

use delight_protocol::mcp::{
    ContextInput, ContextOutput, ExportOutput, InspectOutput, LintInput, ReadOutput, TOOL_NAMES,
    check_agent_identity, tools,
};
use delight_protocol::sync::{Change, ClientMessage, PresenceState, ServerMessage, Snapshot};
use delight_protocol::{
    ALLOWED_TAGS, Actor, AgentDeclaration, AgentInfo, AgentSessionId, Artboard, Asset, Checkpoint,
    ClientInfo, ClientKind, ComponentDefinition, DesignLink, HistoryEntry, Issue, Library, Node,
    Op, PROPERTIES, Policy, Project, PropValue, ProtocolError, Variable, VariableCollection,
    WriteRequest, WriteResult,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures")
}

fn fixture_files() -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(fixtures_dir())
        .expect("crates/protocol/fixtures exists")
        .map(|entry| entry.expect("fixture directory entry").path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    files
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn read_json(path: &Path) -> Value {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()));
    serde_json::from_str(&text)
        .unwrap_or_else(|error| panic!("{} is not valid JSON: {error}", path.display()))
}

/// Typed fixtures: (file name, type name, value).
fn typed_fixtures() -> Vec<(String, String, Value)> {
    fixture_files()
        .into_iter()
        .filter(|path| file_name(path) != "properties.json")
        .map(|path| {
            let name = file_name(&path);
            let mut fixture = read_json(&path);
            let type_name = fixture
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("{name}: no string `type` field"))
                .to_owned();
            let value = fixture
                .get_mut("value")
                .map(Value::take)
                .unwrap_or_else(|| panic!("{name}: no `value` field"));
            (name, type_name, value)
        })
        .collect()
}

fn fixtures_of(type_name: &str) -> Vec<(String, Value)> {
    typed_fixtures()
        .into_iter()
        .filter(|(_, ty, _)| ty == type_name)
        .map(|(name, _, value)| (name, value))
        .collect()
}

/// Turns every number into a float, so `1` and `1.0` compare equal.
fn normalize(value: Value) -> Value {
    match value {
        Value::Number(number) => match number.as_f64().and_then(serde_json::Number::from_f64) {
            Some(float) => Value::Number(float),
            None => Value::Number(number),
        },
        Value::Array(items) => Value::Array(items.into_iter().map(normalize).collect()),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(key, value)| (key, normalize(value)))
                .collect(),
        ),
        other => other,
    }
}

/// The first JSON pointer path where two values differ, with a hint.
fn first_difference(expected: &Value, actual: &Value, path: &str) -> Option<String> {
    match (expected, actual) {
        (Value::Object(expected), Value::Object(actual)) => {
            for (key, expected_child) in expected {
                let child_path = format!("{path}/{key}");
                let Some(actual_child) = actual.get(key) else {
                    return Some(format!(
                        "{child_path}: in the fixture but dropped by the round trip"
                    ));
                };
                if let Some(difference) =
                    first_difference(expected_child, actual_child, &child_path)
                {
                    return Some(difference);
                }
            }
            actual
                .keys()
                .find(|key| !expected.contains_key(*key))
                .map(|key| {
                    format!("{path}/{key}: added by the round trip but missing from the fixture")
                })
        }
        (Value::Array(expected), Value::Array(actual)) => {
            if expected.len() != actual.len() {
                return Some(format!(
                    "{path}: {} items in the fixture, {} after the round trip",
                    expected.len(),
                    actual.len()
                ));
            }
            expected
                .iter()
                .zip(actual)
                .enumerate()
                .find_map(|(index, (expected, actual))| {
                    first_difference(expected, actual, &format!("{path}/{index}"))
                })
        }
        _ if expected == actual => None,
        _ => Some(format!(
            "{}: fixture has {expected}, round trip gives {actual}",
            if path.is_empty() { "/" } else { path }
        )),
    }
}

fn roundtrip<T: DeserializeOwned + Serialize>(value: &Value) -> Result<Value, String> {
    let typed: T = serde_json::from_value(value.clone())
        .map_err(|error| format!("does not deserialize: {error}"))?;
    serde_json::to_value(&typed).map_err(|error| format!("does not serialize: {error}"))
}

fn roundtrip_as(type_name: &str, value: &Value) -> Result<Value, String> {
    match type_name {
        "Actor" => roundtrip::<Actor>(value),
        "AgentDeclaration" => roundtrip::<AgentDeclaration>(value),
        "Project" => roundtrip::<Project>(value),
        "Artboard" => roundtrip::<Artboard>(value),
        "Node" => roundtrip::<Node>(value),
        "VariableCollection" => roundtrip::<VariableCollection>(value),
        "Variable" => roundtrip::<Variable>(value),
        "ComponentDefinition" => roundtrip::<ComponentDefinition>(value),
        "Asset" => roundtrip::<Asset>(value),
        "Library" => roundtrip::<Library>(value),
        "WriteRequest" => roundtrip::<WriteRequest>(value),
        "WriteResult" => roundtrip::<WriteResult>(value),
        "ProtocolError" => roundtrip::<ProtocolError>(value),
        "Issue" => roundtrip::<Issue>(value),
        "Policy" => roundtrip::<Policy>(value),
        "HistoryEntry" => roundtrip::<HistoryEntry>(value),
        "Checkpoint" => roundtrip::<Checkpoint>(value),
        "DesignLink" => roundtrip::<DesignLink>(value),
        "ClientMessage" => roundtrip::<ClientMessage>(value),
        "ServerMessage" => roundtrip::<ServerMessage>(value),
        "PresenceState" => roundtrip::<PresenceState>(value),
        "ContextInput" => roundtrip::<ContextInput>(value),
        "ContextOutput" => roundtrip::<ContextOutput>(value),
        "ReadOutput" => roundtrip::<ReadOutput>(value),
        "InspectOutput" => roundtrip::<InspectOutput>(value),
        "LintInput" => roundtrip::<LintInput>(value),
        "ExportOutput" => roundtrip::<ExportOutput>(value),
        other => Err(format!(
            "unknown fixture type `{other}`; add it here and in the TypeScript fixture test"
        )),
    }
}

/// The `value` of one fixture file.
fn fixture_value(name: &str) -> Value {
    let mut fixture = read_json(&fixtures_dir().join(name));
    fixture["value"].take()
}

fn parse<T: DeserializeOwned>(name: &str, value: Value) -> T {
    serde_json::from_value(value).unwrap_or_else(|error| panic!("{name}: {error}"))
}

#[test]
fn fixtures_round_trip_unchanged() {
    let fixtures = typed_fixtures();
    assert!(!fixtures.is_empty(), "no fixtures found");
    let mut failures = Vec::new();
    for (name, type_name, value) in &fixtures {
        match roundtrip_as(type_name, value) {
            Err(error) => failures.push(format!("{name} ({type_name}): {error}")),
            Ok(actual) => {
                let expected = normalize(value.clone());
                let actual = normalize(actual);
                if expected != actual {
                    let hint = first_difference(&expected, &actual, "")
                        .unwrap_or_else(|| "values differ".to_owned());
                    failures.push(format!("{name} ({type_name}): {hint}"));
                }
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} fixtures failed:\n{}",
        failures.len(),
        fixtures.len(),
        failures.join("\n")
    );
}

#[test]
fn property_registry_matches_fixture() {
    let expected = read_json(&fixtures_dir().join("properties.json"));
    let actual = serde_json::to_value(PROPERTIES).expect("the registry serializes");
    let (expected, actual) = (normalize(expected), normalize(actual));
    if expected != actual {
        let hint = first_difference(&expected, &actual, "").unwrap_or_default();
        panic!("properties.json differs from PROPERTIES: {hint}");
    }
}

fn allows(list: &[&str], value: &str) -> bool {
    list.contains(&value)
}

/// Checks a node's properties against the registry: valid keys (with
/// breakpoints only where responsive), literal kinds, allowed values and
/// token bindings only where tokens are accepted.
fn registry_violations(name: &str, node: &Node) -> Vec<String> {
    let mut violations = Vec::new();
    for (key, value) in &node.props {
        let Some(spec) = key.spec() else {
            violations.push(format!(
                "{name}: {}: `{}` is not a valid key",
                node.id, key.0
            ));
            continue;
        };
        match value {
            PropValue::Token(_) if spec.tokens.is_empty() => violations.push(format!(
                "{name}: {}: `{}` does not accept tokens",
                node.id, key.0
            )),
            PropValue::Token(_) => {}
            literal if literal.kind() != spec.value => violations.push(format!(
                "{name}: {}: `{}` takes {:?}, not {:?}",
                node.id,
                key.0,
                spec.value,
                literal.kind()
            )),
            PropValue::String(string)
                if !spec.allowed.is_empty() && !allows(spec.allowed, &string.value) =>
            {
                violations.push(format!(
                    "{name}: {}: `{}` does not allow `{}`",
                    node.id, key.0, string.value
                ));
            }
            PropValue::String(string)
                if spec.key == "tag" && !allows(ALLOWED_TAGS, &string.value) =>
            {
                violations.push(format!(
                    "{name}: {}: tag `{}` is not allowed",
                    node.id, string.value
                ));
            }
            _ => {}
        }
    }
    violations
}

#[test]
fn node_fixtures_follow_the_property_registry() {
    let mut violations = Vec::new();
    for (name, value) in fixtures_of("Node") {
        let node: Node = parse(&name, value);
        violations.extend(registry_violations(&name, &node));
    }
    for (name, value) in fixtures_of("ServerMessage") {
        let ServerMessage::Subscribed(subscribed) = parse(&name, value) else {
            continue;
        };
        let Snapshot::Artboard(snapshot) = subscribed.snapshot else {
            continue;
        };
        for node in &snapshot.nodes {
            violations.extend(registry_violations(&name, node));
        }
    }
    assert!(violations.is_empty(), "{}", violations.join("\n"));
}

#[test]
fn design_links_round_trip_through_paths() {
    let links = fixtures_of("DesignLink");
    assert!(!links.is_empty(), "no DesignLink fixtures");
    for (name, value) in links {
        let link: DesignLink = parse(&name, value);
        let path = link.to_path();
        assert_eq!(DesignLink::parse(&path), Some(link), "{name}: {path}");
    }
}

/// Position of each op variant. Adding a variant breaks this match, which is
/// the reminder to add it to `write-request-all-ops.json` and the TS mirror.
fn op_index(op: &Op) -> usize {
    match op {
        Op::InsertNodes(_) => 0,
        Op::InsertTsx(_) => 1,
        Op::PatchNode(_) => 2,
        Op::MoveNodes(_) => 3,
        Op::WrapNodes(_) => 4,
        Op::UnwrapNode(_) => 5,
        Op::ReplaceTsx(_) => 6,
        Op::DeleteNodes(_) => 7,
        Op::DuplicateNodes(_) => 8,
        Op::SetInstance(_) => 9,
        Op::UnbindProps(_) => 10,
        Op::CreateArtboard(_) => 11,
        Op::UpdateArtboard(_) => 12,
        Op::MoveArtboard(_) => 13,
        Op::DuplicateArtboard(_) => 14,
        Op::DeleteArtboard(_) => 15,
        Op::CreatePage(_) => 16,
        Op::RenamePage(_) => 17,
        Op::MovePage(_) => 18,
        Op::DuplicatePage(_) => 19,
        Op::DeletePage(_) => 20,
        Op::RenameProject(_) => 21,
        Op::CreateCollection(_) => 22,
        Op::UpdateCollection(_) => 23,
        Op::DeleteCollection(_) => 24,
        Op::AddMode(_) => 25,
        Op::RenameMode(_) => 26,
        Op::RemoveMode(_) => 27,
        Op::CreateVariable(_) => 28,
        Op::UpdateVariable(_) => 29,
        Op::DuplicateVariable(_) => 30,
        Op::DeleteVariable(_) => 31,
        Op::ReplaceVariable(_) => 32,
        Op::CreateComponent(_) => 33,
        Op::UpdateComponent(_) => 34,
        Op::DeleteComponent(_) => 35,
        Op::AddAsset(_) => 36,
        Op::RenameAsset(_) => 37,
        Op::DeleteAsset(_) => 38,
        Op::SetPolicy(_) => 39,
        Op::RecordException(_) => 40,
        Op::RemoveException(_) => 41,
    }
}

const OP_COUNT: usize = 42;

#[test]
fn all_ops_fixture_covers_every_op() {
    let name = "write-request-all-ops.json";
    let request: WriteRequest = parse(name, fixture_value(name));
    let mut seen = [false; OP_COUNT];
    for op in &request.ops {
        seen[op_index(op)] = true;
    }
    let missing: Vec<usize> = (0..OP_COUNT).filter(|index| !seen[*index]).collect();
    assert!(
        missing.is_empty(),
        "{name} has no op at positions {missing:?} of `op_index`"
    );
}

/// Position of each change variant, as for [`op_index`].
fn change_index(change: &Change) -> usize {
    match change {
        Change::ProjectUpdated(_) => 0,
        Change::PageUpserted(_) => 1,
        Change::PageRemoved(_) => 2,
        Change::ArtboardUpserted(_) => 3,
        Change::ArtboardRemoved(_) => 4,
        Change::NodeUpserted(_) => 5,
        Change::NodeRemoved(_) => 6,
        Change::CollectionUpserted(_) => 7,
        Change::CollectionRemoved(_) => 8,
        Change::VariableUpserted(_) => 9,
        Change::VariableRemoved(_) => 10,
        Change::ComponentUpserted(_) => 11,
        Change::ComponentRemoved(_) => 12,
        Change::AssetUpserted(_) => 13,
        Change::AssetRemoved(_) => 14,
        Change::IssueUpserted(_) => 15,
        Change::IssueRemoved(_) => 16,
        Change::PolicyUpdated(_) => 17,
        Change::ExceptionUpserted(_) => 18,
        Change::ExceptionRemoved(_) => 19,
    }
}

const CHANGE_COUNT: usize = 20;

#[test]
fn patch_fixture_covers_every_change_and_carries_a_cursor() {
    let name = "server-patch.json";
    let message: ServerMessage = parse(name, fixture_value(name));
    let ServerMessage::Patch(patch) = message else {
        panic!("{name} is not a patch");
    };
    assert!(patch.cursor.is_some(), "{name} has no agent cursor");
    let mut seen = [false; CHANGE_COUNT];
    for change in &patch.changes {
        seen[change_index(change)] = true;
    }
    let missing: Vec<usize> = (0..CHANGE_COUNT).filter(|index| !seen[*index]).collect();
    assert!(
        missing.is_empty(),
        "{name} has no change at positions {missing:?} of `change_index`"
    );
}

#[test]
fn every_message_variant_has_a_fixture() {
    let tags = |type_name: &str| -> BTreeSet<String> {
        fixtures_of(type_name)
            .into_iter()
            .filter_map(|(_, value)| value.get("type").and_then(Value::as_str).map(str::to_owned))
            .collect()
    };
    let client: BTreeSet<String> = [
        "hello",
        "subscribe",
        "unsubscribe",
        "write",
        "presence",
        "resync",
        "ping",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    let server: BTreeSet<String> = [
        "welcome",
        "subscribed",
        "patch",
        "writeAccepted",
        "error",
        "presenceUpserted",
        "presenceRemoved",
        "resyncRequired",
        "generationChanged",
        "pong",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    assert_eq!(tags("ClientMessage"), client);
    assert_eq!(tags("ServerMessage"), server);
}

#[test]
fn lists_the_fifteen_tools_with_object_schemas() {
    let tools = tools();
    assert_eq!(tools.len(), 15);
    let names: Vec<&str> = tools.iter().map(|tool| tool.name).collect();
    assert_eq!(names, TOOL_NAMES);
    for tool in &tools {
        assert!(
            !tool.description.is_empty(),
            "{} has no description",
            tool.name
        );
        assert_eq!(tool.input_schema["type"], "object", "{} input", tool.name);
        assert_eq!(tool.output_schema["type"], "object", "{} output", tool.name);
    }
    let listed = serde_json::to_value(&tools).expect("tool list serializes");
    assert_eq!(listed.as_array().map(Vec::len), Some(15));
}

#[test]
fn mutating_calls_need_an_agent_declaration_first() {
    let expected = fixture_value("error-agent-identity-required.json");
    let write = json!({ "projectId": "prj_0193f2a4c1d27b3e", "ops": [] });
    let error = check_agent_identity("write", &write, None).expect_err("write without identity");
    assert_eq!(
        normalize(serde_json::to_value(error).unwrap()),
        normalize(expected)
    );

    let refused = [
        (
            "canvas",
            json!({ "ops": [{ "op": "deletePage", "pageId": "pg_0193f2a4c1d27b3e" }] }),
        ),
        ("tokens", json!({ "action": "apply" })),
        ("components", json!({ "action": "apply" })),
        ("assets", json!({ "action": "upload" })),
        ("lint", json!({ "action": "applyFix" })),
        ("history", json!({ "action": "undo" })),
        ("checkpoint", json!({ "action": "restore" })),
    ];
    for (tool, arguments) in &refused {
        assert!(
            check_agent_identity(tool, arguments, None).is_err(),
            "{tool} {arguments} must need an agent declaration"
        );
    }

    let allowed = [
        ("context", json!({})),
        ("project", json!({ "action": "create" })),
        ("read", json!({})),
        ("canvas", json!({ "ops": [] })),
        ("tokens", json!({ "action": "list" })),
        ("lint", json!({ "action": "run" })),
        ("history", json!({ "action": "list" })),
        ("checkpoint", json!({ "action": "compare" })),
        ("export", json!({ "kind": "react" })),
    ];
    for (tool, arguments) in &allowed {
        assert!(
            check_agent_identity(tool, arguments, None).is_ok(),
            "{tool} {arguments} must not need an agent declaration"
        );
    }

    let agent = AgentInfo {
        session_id: AgentSessionId::generate(),
        client: ClientInfo {
            name: "codex-mcp-client".into(),
            version: "1.0.0".into(),
        },
        client_kind: ClientKind::Codex,
        model: "gpt-6.3-astra".into(),
        reasoning_effort: "high".into(),
    };
    assert!(check_agent_identity("write", &write, Some(&agent)).is_ok());
}
