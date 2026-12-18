//! Prints the tool catalog (run with `--nocapture`) and checks that every
//! example call parses as its tool's input.

use delight_mcp::{list_tools, tool_example};
use delight_protocol::WriteRequest;
use delight_protocol::mcp::{
    AssetsInput, CanvasInput, CheckpointInput, ComponentsInput, ContextInput, ExportInput,
    FindInput, HistoryInput, InspectInput, LintInput, ProjectInput, ReadInput, SelectionInput,
    TOOL_NAMES, TokensInput,
};
use serde::de::DeserializeOwned;
use serde_json::Value;

fn parses<T: DeserializeOwned>(name: &str, example: &Value) {
    if let Err(err) = serde_json::from_value::<T>(example.clone()) {
        panic!("the `{name}` example does not parse: {err}\n{example}");
    }
}

#[test]
fn tool_catalog() {
    let tools = list_tools();
    assert_eq!(tools.len(), 15);
    for tool in &tools {
        let name = tool["name"].as_str().expect("name");
        let example = tool_example(name).expect("example");
        println!("== {name}: {}", tool["title"].as_str().unwrap_or_default());
        println!("{}", tool["description"].as_str().unwrap_or_default());
        println!(
            "annotations: {}",
            serde_json::to_string(&tool["annotations"]).unwrap_or_default()
        );
        println!(
            "input schema: {}",
            serde_json::to_string_pretty(&tool["inputSchema"]).unwrap_or_default()
        );
        println!(
            "output schema: {} bytes\n",
            serde_json::to_string(&tool["outputSchema"])
                .map(|text| text.len())
                .unwrap_or_default()
        );
        match name {
            "project" => parses::<ProjectInput>(name, &example),
            "context" => parses::<ContextInput>(name, &example),
            "selection" => parses::<SelectionInput>(name, &example),
            "find" => parses::<FindInput>(name, &example),
            "read" => parses::<ReadInput>(name, &example),
            "canvas" => parses::<CanvasInput>(name, &example),
            "write" => parses::<WriteRequest>(name, &example),
            "tokens" => parses::<TokensInput>(name, &example),
            "components" => parses::<ComponentsInput>(name, &example),
            "assets" => parses::<AssetsInput>(name, &example),
            "inspect" => parses::<InspectInput>(name, &example),
            "lint" => parses::<LintInput>(name, &example),
            "history" => parses::<HistoryInput>(name, &example),
            "checkpoint" => parses::<CheckpointInput>(name, &example),
            "export" => parses::<ExportInput>(name, &example),
            other => panic!("unexpected tool {other}"),
        }
    }
    let names: Vec<&str> = tools
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    assert_eq!(names, TOOL_NAMES);
}
