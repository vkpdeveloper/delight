//! Checks the embedded starter library against the W1-20 acceptance tests:
//! every definition validates against the contracts, every class string is
//! static, and paired foregrounds reach 4.5:1 in both color modes.

use delight_protocol::{ComponentDefinition, Library, TokenRef, VariableType, VariableValue};
use delight_starter::color::contrast_ratio;
use delight_starter::{
    BASE_UI, FOREGROUND_PAIRS, MIN_TEXT_CONTRAST, ModeSelection, Problem, class_problems,
    collections, component, components, families, library, manifest, resolve, resolve_color,
    review_entries, sha256_hex, support_files, validate_library, variable, variable_id, variables,
};
use std::collections::BTreeSet;

const FAMILY_KEYS: &[&str] = &[
    "button",
    "input",
    "label",
    "textarea",
    "select",
    "checkbox",
    "radio-group",
    "switch",
    "card",
    "dialog",
    "dropdown-menu",
    "tabs",
    "tooltip",
    "badge",
    "avatar",
    "separator",
    "table",
];

fn class_strings(definition: &ComponentDefinition) -> Vec<(String, &str)> {
    let mut strings = vec![("baseClasses".to_owned(), definition.base_classes.as_str())];
    for axis in &definition.variants {
        for option in &axis.options {
            strings.push((
                format!("variants.{}.{}", axis.name, option.name),
                option.classes.as_str(),
            ));
        }
    }
    strings
}

/// The npm package an import path belongs to: `@base-ui/react/button`
/// belongs to `@base-ui/react`, `lucide-react` to itself.
fn package_of(path: &str) -> String {
    let parts: Vec<&str> = path.split('/').collect();
    if path.starts_with('@') {
        parts[..2.min(parts.len())].join("/")
    } else {
        parts[0].to_owned()
    }
}

fn imports(source: &str) -> Vec<&str> {
    source
        .lines()
        .filter_map(|line| line.split_once(" from \"").map(|(_, rest)| rest))
        .filter_map(|rest| rest.split_once('"').map(|(path, _)| path))
        .collect()
}

#[test]
fn the_starter_library_validates() {
    let problems = validate_library(&library());
    assert!(
        problems.is_empty(),
        "the starter library has problems:\n{}",
        problems
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("\n")
    );
}

#[test]
fn every_instance_may_carry_an_accessible_name() {
    for definition in components() {
        assert!(
            definition
                .override_rules
                .allowed
                .iter()
                .any(|key| key.as_str() == "ariaLabel"),
            "{} instances cannot set ariaLabel",
            definition.name
        );
    }
}

#[test]
fn the_library_round_trips_through_the_contract() {
    let library = library();
    let json = serde_json::to_string(&library).expect("serializes");
    let back: Library = serde_json::from_str(&json).expect("parses as a contract library");
    assert_eq!(back, library);
}

#[test]
fn every_family_of_the_starter_set_is_present() {
    let keys: Vec<&str> = families()
        .iter()
        .map(|family| family.key.as_str())
        .collect();
    assert_eq!(keys, FAMILY_KEYS);
    for family in families() {
        assert!(!family.components.is_empty(), "{} has no parts", family.key);
        assert_eq!(family.file_name, format!("{}.tsx", family.key));
        assert!(family.registry_item.starts_with("@shadcn/"));
        for id in &family.components {
            let definition = components()
                .iter()
                .find(|definition| &definition.id == id)
                .expect("each listed part has a definition");
            assert_eq!(definition.tsx, family.source);
        }
    }
    let listed: usize = families()
        .iter()
        .map(|family| family.components.len())
        .sum();
    assert_eq!(listed, components().len());
    for name in [
        "Button",
        "Input",
        "Label",
        "Textarea",
        "Select",
        "Checkbox",
        "RadioGroup",
        "Switch",
        "Card",
        "Dialog",
        "DropdownMenu",
        "Tabs",
        "Tooltip",
        "Badge",
        "Avatar",
        "Separator",
        "Table",
    ] {
        assert!(component(name).is_some(), "missing {name}");
    }
}

#[test]
fn every_class_string_is_static_and_written_out_in_the_source() {
    for definition in components() {
        for (path, classes) in class_strings(definition) {
            let problems = class_problems(classes);
            assert!(
                problems.is_empty(),
                "{}.{path}: {problems:?}",
                definition.name
            );
            if !classes.is_empty() {
                assert!(
                    definition.tsx.contains(&format!("\"{classes}\"")),
                    "{}.{path} is not written out whole in the source, so a build tool could not find it: {classes}",
                    definition.name
                );
            }
        }
    }
}

#[test]
fn sources_import_only_pinned_packages_and_name_their_foundation() {
    let manifest = manifest();
    let support: BTreeSet<&str> = support_files().iter().map(|file| file.path).collect();
    for family in families() {
        let mut packages = BTreeSet::new();
        for path in imports(family.source) {
            if let Some(local) = path.strip_prefix("@/") {
                if let Some(item) = local.strip_prefix("components/ui/") {
                    assert!(
                        family.registry_dependencies.iter().any(|dep| dep == item),
                        "{} imports {path} without listing `{item}` as a registry dependency",
                        family.key
                    );
                } else {
                    assert!(
                        support.contains(format!("{local}.ts").as_str()),
                        "{} imports {path}, which the starter does not ship",
                        family.key
                    );
                }
                continue;
            }
            packages.insert(package_of(path));
        }
        let declared: BTreeSet<String> = family.dependencies.iter().cloned().collect();
        assert_eq!(packages, declared, "{} dependencies", family.key);
        for package in &packages {
            assert!(
                manifest.packages.contains_key(package),
                "{} imports {package}, which the manifest does not pin",
                family.key
            );
        }
        let on_base_ui = packages.contains(&manifest.foundation.name);
        assert_eq!(
            family.foundation.as_deref() == Some(BASE_UI),
            on_base_ui,
            "{} foundation",
            family.key
        );
    }
    assert!(!manifest.registry.version.is_empty());
    assert_eq!(manifest.foundation.name, "@base-ui/react");
    assert_eq!(
        manifest.packages.get("@base-ui/react"),
        Some(&manifest.foundation.version)
    );
}

#[test]
fn paired_foregrounds_reach_aa_contrast_in_light_and_dark() {
    let library = library();
    let color = collections()
        .iter()
        .find(|collection| collection.name == "Color")
        .expect("a Color collection");
    let names: Vec<&str> = color.modes.iter().map(|mode| mode.name.as_str()).collect();
    assert_eq!(names, ["Light", "Dark"]);
    for mode in &color.modes {
        let modes = ModeSelection::from([(color.id.clone(), mode.id.clone())]);
        for (background, foreground) in FOREGROUND_PAIRS {
            let color_of = |name: &str| {
                let id = variable_id(name).unwrap_or_else(|| panic!("no `{name}` token"));
                resolve_color(&library, &id, &modes)
                    .unwrap_or_else(|error| panic!("`{name}` in {}: {error}", mode.name))
            };
            let back = color_of(background);
            let front = color_of(foreground);
            assert!(
                back.is_opaque(),
                "`{background}` is a background, so it must be opaque in {}",
                mode.name
            );
            let ratio = contrast_ratio(front, back);
            assert!(
                ratio >= MIN_TEXT_CONTRAST,
                "`{foreground}` on `{background}` is {ratio:.2}:1 in {}",
                mode.name
            );
        }
    }
}

#[test]
fn the_shadcn_semantic_tokens_are_there_in_both_modes() {
    let color = collections()
        .iter()
        .find(|collection| collection.name == "Color")
        .expect("a Color collection");
    for name in [
        "background",
        "foreground",
        "primary",
        "primary-foreground",
        "secondary",
        "muted",
        "accent",
        "destructive",
        "border",
        "input",
        "ring",
    ] {
        let token = variable(name).unwrap_or_else(|| panic!("no `{name}` token"));
        assert_eq!(token.collection_id, color.id, "`{name}` collection");
        assert_eq!(token.css_name, format!("--{name}"));
        assert_eq!(token.value_type, VariableType::Color);
        for mode in &color.modes {
            assert!(
                token.values.contains_key(&mode.id),
                "`{name}` in {}",
                mode.name
            );
        }
    }
    let radius = variable("radius").expect("a radius token");
    assert_eq!(radius.css_name, "--radius");
    assert_eq!(radius.value_type, VariableType::Dimension);
}

#[test]
fn density_has_comfortable_and_compact_modes() {
    let library = library();
    let density = collections()
        .iter()
        .find(|collection| collection.name == "Density")
        .expect("a Density collection");
    let names: Vec<&str> = density
        .modes
        .iter()
        .map(|mode| mode.name.as_str())
        .collect();
    assert_eq!(names, ["Comfortable", "Compact"]);
    assert_eq!(density.default_mode_id, density.modes[0].id);
    for name in ["spacing", "radius"] {
        let id = variable_id(name).unwrap_or_else(|| panic!("no `{name}` token"));
        let sizes: Vec<f64> = density
            .modes
            .iter()
            .map(|mode| {
                let modes = ModeSelection::from([(density.id.clone(), mode.id.clone())]);
                match resolve(&library, &id, &modes) {
                    Ok(VariableValue::Dimension(value)) => value.value,
                    other => panic!("`{name}` in {}: {other:?}", mode.name),
                }
            })
            .collect();
        assert!(
            sizes[1] < sizes[0],
            "Compact `{name}` should be smaller than Comfortable: {sizes:?}"
        );
    }
}

#[test]
fn ids_are_stable_and_the_library_is_the_same_every_time() {
    assert_eq!(
        component("Button").map(|button| button.id.as_str()),
        Some("cmp_starterButton")
    );
    assert_eq!(
        component("DropdownMenuItem").map(|item| item.id.as_str()),
        Some("cmp_starterDropdownMenuItem")
    );
    assert_eq!(
        variable_id("primary").as_ref().map(|id| id.as_str()),
        Some("var_starterPrimary")
    );
    assert_eq!(library(), library());
    assert!(variables().iter().all(|token| token.id.is_valid()));
    assert!(
        components()
            .iter()
            .all(|definition| definition.id.is_valid())
    );
}

#[test]
fn review_entries_pin_every_family_to_the_registry_version() {
    let entries = review_entries();
    assert_eq!(entries.len(), FAMILY_KEYS.len());
    let version = &manifest().registry.version;
    for (entry, family) in entries.iter().zip(families()) {
        assert_eq!(&entry.pinned_version, version);
        assert_eq!(entry.baseline_sha256, sha256_hex(family.source));
        assert_eq!(entry.baseline_sha256.len(), 64);
        assert!(
            entry
                .baseline_sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        );
        assert_eq!(entry.components, family.components);
    }
    for definition in components() {
        assert_eq!(definition.source.pinned_version.as_ref(), Some(version));
        assert_eq!(definition.source.local_revision, 0);
        assert!(!definition.protected);
    }
    assert_eq!(
        sha256_hex("abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

#[test]
fn the_validator_catches_broken_definitions_and_tokens() {
    assert!(!broken_button(|button| button.base_classes.push_str(" bg-${tone}")).is_empty());
    assert!(!broken_button(|button| button.base_classes.push_str(" text-blue-600")).is_empty());
    assert!(!broken_button(|button| button.variants[0].default_option = "nope".into()).is_empty());
    assert!(!broken_button(|button| button.states.clear()).is_empty());
    assert!(!broken_button(|button| button.tsx.clear()).is_empty());

    let mut library = library();
    let primary = variable_id("primary").expect("primary");
    let foreground = variable_id("primary-foreground").expect("primary-foreground");
    for token in &mut library.variables {
        let target = if token.id == primary {
            foreground.clone()
        } else if token.id == foreground {
            primary.clone()
        } else {
            continue;
        };
        for value in token.values.values_mut() {
            *value = VariableValue::Alias(TokenRef {
                variable_id: target.clone(),
            });
        }
    }
    assert!(!validate_library(&library).is_empty());
}

/// The starter library with one change to its Button, validated.
fn broken_button(change: impl FnOnce(&mut ComponentDefinition)) -> Vec<Problem> {
    let mut library = library();
    let button = library
        .components
        .iter_mut()
        .find(|definition| definition.name == "Button")
        .expect("a Button");
    change(button);
    validate_library(&library)
}
