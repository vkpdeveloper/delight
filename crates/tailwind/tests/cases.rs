//! Runs the golden cases in `fixtures/cases.json`. The TypeScript package
//! runs the same file, so both languages map classes the same way.

use delight_protocol::{CollectionId, Library, ModeId, PropKey, PropValue};
use delight_tailwind::{
    PropMap, Theme, apply_class, classes_to_props, classify, prop_to_class, props_to_classes,
    same_value,
};
use serde_json::Value;
use std::collections::BTreeMap;

fn fixture() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/cases.json");
    let text = std::fs::read_to_string(path).expect("read fixtures/cases.json");
    serde_json::from_str(&text).expect("parse fixtures/cases.json")
}

fn theme(spec: &Value) -> Theme {
    let Some(library) = spec.get("library") else {
        return Theme::default();
    };
    let library: Library = serde_json::from_value(library.clone()).expect("library");
    let modes: BTreeMap<CollectionId, ModeId> = spec
        .get("modes")
        .map(|m| serde_json::from_value(m.clone()).expect("modes"))
        .unwrap_or_default();
    Theme::from_library(&library, &modes)
}

fn props(value: &Value) -> PropMap {
    serde_json::from_value(value.clone()).expect("props")
}

fn same_props(actual: &PropMap, expected: &PropMap) -> bool {
    actual.len() == expected.len()
        && expected
            .iter()
            .all(|(key, value)| actual.get(key).is_some_and(|have| same_value(have, value)))
}

fn check_props(
    name: &str,
    result: Result<PropMap, delight_protocol::ProtocolError>,
    expect: &Value,
    failures: &mut Vec<String>,
) {
    match (result, expect.get("error")) {
        (Ok(actual), None) => {
            let expected = props(&expect["props"]);
            if !same_props(&actual, &expected) {
                failures.push(format!(
                    "{name}: expected {}, got {}",
                    expect["props"],
                    serde_json::to_value(&actual).unwrap()
                ));
            }
        }
        (Err(error), Some(code)) => {
            let actual = serde_json::to_value(error.code).unwrap();
            if &actual != code {
                failures.push(format!("{name}: expected error {code}, got {actual}"));
            }
        }
        (Ok(actual), Some(code)) => failures.push(format!(
            "{name}: expected error {code}, got {}",
            serde_json::to_value(&actual).unwrap()
        )),
        (Err(error), None) => failures.push(format!(
            "{name}: expected {}, got error {:?}: {}",
            expect["props"], error.code, error.message
        )),
    }
}

#[test]
fn golden_cases() {
    let fixture = fixture();
    let themes: BTreeMap<String, Theme> = fixture["themes"]
        .as_object()
        .expect("themes")
        .iter()
        .map(|(name, spec)| (name.clone(), theme(spec)))
        .collect();
    let cases = fixture["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());

    let mut failures = Vec::new();
    for (index, case) in cases.iter().enumerate() {
        let theme = &themes[case["theme"].as_str().expect("theme name")];
        let op = case["op"].as_str().expect("op");
        let name = format!("case {index} ({op} on {})", case["theme"]);
        let expect = &case["expect"];
        let original = case.get("original").and_then(Value::as_str);
        match op {
            "toProps" => {
                let classes = case["classes"].as_str().unwrap();
                let name = format!("{name} `{classes}`");
                check_props(
                    &name,
                    classes_to_props(classes, theme),
                    expect,
                    &mut failures,
                );
            }
            "applyClass" => {
                let class = case["class"].as_str().unwrap();
                let mut node = props(&case["props"]);
                let breakpoint = case["breakpoint"].as_str();
                let result = apply_class(&mut node, class, breakpoint, theme).map(|_| node);
                let name = format!("{name} `{class}` at {breakpoint:?}");
                check_props(&name, result, expect, &mut failures);
            }
            "classify" => {
                let class = case["class"].as_str().unwrap();
                let actual = serde_json::to_value(classify(class, theme)).unwrap();
                if &actual != expect {
                    failures.push(format!("{name} `{class}`: expected {expect}, got {actual}"));
                }
            }
            "toClass" => {
                let key = PropKey::new(case["key"].as_str().unwrap());
                let value: PropValue = serde_json::from_value(case["value"].clone()).unwrap();
                let actual =
                    serde_json::to_value(prop_to_class(&key, &value, theme, original)).unwrap();
                if &actual != expect {
                    failures.push(format!(
                        "{name} {} = {}: expected {expect}, got {actual}",
                        key.as_str(),
                        case["value"]
                    ));
                }
            }
            "toClasses" => {
                let node = props(&case["props"]);
                let actual =
                    serde_json::to_value(props_to_classes(&node, theme, original)).unwrap();
                if &actual != expect {
                    failures.push(format!("{name}: expected {expect}, got {actual}"));
                }
            }
            other => failures.push(format!("{name}: unknown op `{other}`")),
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} golden cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
}
