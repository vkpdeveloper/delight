//! Acceptance tests for checkpoints, compare, restore, recover and the
//! activity log, against the in-memory snapshot store.

use delight_history::hash::sha256_hex;
use delight_history::{
    ActivityQuery, ArtboardSnapshot, BindingAction, BindingStatus, DependencyKind, History,
    MemorySnapshotStore, NewCheckpoint, NewEntry, NoAssetBytes, ProjectState, RecoverRequest,
    RestoreRequest, TouchKind, TouchedNode, describe_actor, resolve_variable, validate_actor,
};
use delight_protocol::{
    Actor, ActorId, AgentSessionId, ArtboardChangeKind, ArtboardId, AssetId, ChangeSummary,
    CheckpointVersion, ClientKind, CollectionId, ComponentId, ErrorCode, Library, ModeId, NodeId,
    Op, OperationId, PageId, ProjectId, PropKey, PropValue, RecoverMode, VariableId, VariableValue,
    VersionRef,
};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const SAVED_AT: &str = "2026-12-17T10:00:00Z";
const LATER: &str = "2026-12-17T11:00:00Z";

const INDIGO_LIGHT: &str = "#4f46e5";
const INDIGO_DARK: &str = "#818cf8";
const TEAL: &str = "#0d9488";
const BUTTON_CLASSES: &str = "rounded-md px-4 py-2";
const LOGO_BYTES: &[u8] = b"logo image bytes";
const INTER_BYTES: &[u8] = b"inter font bytes";

fn from<T: DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).expect("fixture matches the contracts")
}

// ---- Actors ----

fn person() -> Actor {
    from(json!({
        "id": ActorId::generate(),
        "kind": "person",
        "displayName": "Avery Lee",
        "color": "#0090ff",
    }))
}

fn agent(
    name: &str,
    client_kind: &str,
    client_name: &str,
    session: &AgentSessionId,
    model: &str,
    effort: &str,
) -> Actor {
    from(json!({
        "id": ActorId::generate(),
        "kind": "agent",
        "displayName": name,
        "color": "#e5484d",
        "agent": {
            "sessionId": session,
            "client": { "name": client_name, "version": "1.0.0" },
            "clientKind": client_kind,
            "model": model,
            "reasoningEffort": effort,
        },
    }))
}

fn amber_falcon(session: &AgentSessionId, model: &str, effort: &str) -> Actor {
    agent("Amber Falcon", "codex", "codex-cli", session, model, effort)
}

fn cobalt_heron(session: &AgentSessionId) -> Actor {
    agent(
        "Cobalt Heron",
        "claudeCode",
        "claude-code",
        session,
        "claude-sonnet-4-5",
        "medium",
    )
}

// ---- The billing flow ----

/// A billing flow with a light and a dark artboard, sharing a font, the
/// primary action color, a Button and a logo image.
struct Billing {
    state: ProjectState,
    assets: BTreeMap<AssetId, Vec<u8>>,
    page: PageId,
    light: ArtboardId,
    dark: ArtboardId,
    font_body: VariableId,
    primary: VariableId,
    indigo: VariableId,
    button: ComponentId,
    logo: AssetId,
    heading: NodeId,
}

fn variable(
    id: &VariableId,
    collection: &CollectionId,
    name: &str,
    value_type: &str,
    tier: &str,
    values: &[(&ModeId, Value)],
) -> Value {
    let mut by_mode = Map::new();
    for (mode, value) in values {
        by_mode.insert(mode.to_string(), value.clone());
    }
    json!({
        "id": id,
        "collectionId": collection,
        "name": name,
        "type": value_type,
        "tier": tier,
        "values": by_mode,
        "cssName": format!("--{}", name.replace('.', "-")),
        "revision": 1,
    })
}

fn color(value: &str) -> Value {
    json!({ "kind": "color", "value": value })
}

fn alias(id: &VariableId) -> Value {
    json!({ "kind": "alias", "variableId": id })
}

fn token(id: &VariableId) -> Value {
    json!({ "kind": "token", "variableId": id })
}

fn button_definition(id: &ComponentId, classes: &str, revision: u64) -> Value {
    json!({
        "id": id,
        "name": "Button",
        "source": { "registryItem": "@shadcn/button", "localRevision": 0 },
        "properties": [
            { "name": "label", "type": "string", "required": true },
        ],
        "baseClasses": classes,
        "tsx": "<button className={classes}>{label}</button>",
        "overrideRules": { "allowed": ["background"], "reserved": [] },
        "revision": revision,
    })
}

fn asset(id: &AssetId, name: &str, kind: &str, mime: &str, bytes: &[u8]) -> Value {
    json!({
        "id": id,
        "name": name,
        "kind": kind,
        "mime": mime,
        "sha256": sha256_hex(bytes),
        "bytes": bytes.len(),
        "license": "redistributable",
    })
}

fn artboard(
    id: &ArtboardId,
    page: &PageId,
    name: &str,
    x: f64,
    modes: &BTreeMap<CollectionId, ModeId>,
) -> Value {
    json!({
        "id": id,
        "pageId": page,
        "name": name,
        "order": format!("a{}", x as u32 / 100),
        "x": x,
        "y": 0.0,
        "width": 1280.0,
        "height": 800.0,
        "revision": 1,
        "modes": modes,
    })
}

fn node(
    id: &NodeId,
    artboard: &ArtboardId,
    parent: Option<&NodeId>,
    order: &str,
    kind: &str,
    name: &str,
    props: Value,
) -> Value {
    json!({
        "id": id,
        "artboardId": artboard,
        "parentId": parent,
        "order": order,
        "kind": kind,
        "name": name,
        "props": props,
    })
}

/// The nodes of one billing artboard: a page frame holding a heading, the
/// logo and a Pay button.
fn billing_nodes(
    artboard: &ArtboardId,
    heading: &NodeId,
    surface: &VariableId,
    font_body: &VariableId,
    primary: &VariableId,
    button: &ComponentId,
    logo: &AssetId,
) -> Vec<Value> {
    let root = NodeId::generate();
    let logo_node = NodeId::generate();
    let pay = NodeId::generate();
    let mut instance = node(
        &pay,
        artboard,
        Some(&root),
        "a3",
        "instance",
        "Pay",
        json!({
            "background": token(primary),
            "boxShadow": {
                "kind": "shadows",
                "value": [{
                    "x": 0.0,
                    "y": 1.0,
                    "blur": 2.0,
                    "spread": 0.0,
                    "color": INDIGO_LIGHT,
                    "colorToken": { "variableId": primary },
                }],
            },
        }),
    );
    instance["instance"] = json!({
        "componentId": button,
        "props": { "label": "Pay now" },
    });
    vec![
        node(
            &root,
            artboard,
            None,
            "a0",
            "frame",
            "Page",
            json!({ "background": token(surface) }),
        ),
        node(
            heading,
            artboard,
            Some(&root),
            "a1",
            "text",
            "Heading",
            json!({
                "fontFamily": token(font_body),
                "text": { "kind": "string", "value": "Billing" },
            }),
        ),
        node(
            &logo_node,
            artboard,
            Some(&root),
            "a2",
            "image",
            "Logo",
            json!({ "assetId": { "kind": "string", "value": logo } }),
        ),
        instance,
    ]
}

fn billing() -> Billing {
    let project = ProjectId::generate();
    let page = PageId::generate();
    let color_collection = CollectionId::generate();
    let type_collection = CollectionId::generate();
    let light_mode = ModeId::generate();
    let dark_mode = ModeId::generate();
    let base_mode = ModeId::generate();
    let indigo = VariableId::generate();
    let primary = VariableId::generate();
    let surface = VariableId::generate();
    let font_body = VariableId::generate();
    let button = ComponentId::generate();
    let logo = AssetId::generate();
    let inter = AssetId::generate();
    let light = ArtboardId::generate();
    let dark = ArtboardId::generate();
    let heading = NodeId::generate();
    let dark_heading = NodeId::generate();

    let library: Library = from(json!({
        "revision": 1,
        "collections": [
            {
                "id": color_collection,
                "name": "Color",
                "modes": [
                    { "id": light_mode, "name": "Light" },
                    { "id": dark_mode, "name": "Dark" },
                ],
                "defaultModeId": light_mode,
                "order": "a0",
            },
            {
                "id": type_collection,
                "name": "Type",
                "modes": [{ "id": base_mode, "name": "Base" }],
                "defaultModeId": base_mode,
                "order": "a1",
            },
        ],
        "variables": [
            variable(&indigo, &color_collection, "color.indigo.600", "color", "primitive", &[
                (&light_mode, color(INDIGO_LIGHT)),
                (&dark_mode, color(INDIGO_DARK)),
            ]),
            variable(&primary, &color_collection, "action.primary", "color", "semantic", &[
                (&light_mode, alias(&indigo)),
                (&dark_mode, alias(&indigo)),
            ]),
            variable(&surface, &color_collection, "surface", "color", "semantic", &[
                (&light_mode, color("#ffffff")),
                (&dark_mode, color("#0b0b0f")),
            ]),
            variable(&font_body, &type_collection, "font.body", "fontFamily", "semantic", &[
                (&base_mode, json!({ "kind": "fontFamily", "value": "Inter" })),
            ]),
        ],
        "components": [button_definition(&button, BUTTON_CLASSES, 1)],
        "assets": [
            asset(&logo, "logo.png", "image", "image/png", LOGO_BYTES),
            asset(&inter, "Inter.woff2", "font", "font/woff2", INTER_BYTES),
        ],
    }));

    let light_modes = BTreeMap::from([(color_collection.clone(), light_mode.clone())]);
    let dark_modes = BTreeMap::from([(color_collection.clone(), dark_mode.clone())]);
    let snapshot = |id: &ArtboardId,
                    name: &str,
                    x: f64,
                    modes: &BTreeMap<CollectionId, ModeId>,
                    heading: &NodeId| {
        ArtboardSnapshot::new(
            from(artboard(id, &page, name, x, modes)),
            billing_nodes(id, heading, &surface, &font_body, &primary, &button, &logo)
                .into_iter()
                .map(from)
                .collect(),
        )
    };
    let artboards = vec![
        snapshot(&light, "Billing (Light)", 0.0, &light_modes, &heading),
        snapshot(&dark, "Billing (Dark)", 1400.0, &dark_modes, &dark_heading),
    ];

    let state = ProjectState {
        project: from(json!({
            "id": project,
            "name": "Billing",
            "formatVersion": 1,
            "generation": 1,
            "documentRevision": 1,
            "libraryRevision": 1,
            "createdAt": SAVED_AT,
            "updatedAt": SAVED_AT,
        })),
        pages: vec![from(json!({ "id": page, "name": "Flows", "order": "a0" }))],
        artboards,
        library,
        policy: from(json!({ "enforcement": "guided", "rules": [] })),
        exceptions: Vec::new(),
    }
    .normalized();
    state.check().expect("the fixture is consistent");

    let assets = BTreeMap::from([
        (logo.clone(), LOGO_BYTES.to_vec()),
        (inter, INTER_BYTES.to_vec()),
    ]);
    Billing {
        state,
        assets,
        page,
        light,
        dark,
        font_body,
        primary,
        indigo,
        button,
        logo,
        heading,
    }
}

impl Billing {
    /// The flow after the shared font, the primary color and the Button
    /// shape change and the logo is removed.
    fn changed(&self) -> ProjectState {
        let mut state = self.state.clone();
        state.project.document_revision += 1;
        state.project.library_revision += 1;
        state.library.revision += 1;
        for variable in &mut state.library.variables {
            if variable.id == self.font_body {
                for value in variable.values.values_mut() {
                    *value = from(json!({ "kind": "fontFamily", "value": "Geist" }));
                }
                variable.revision += 1;
            }
            if variable.id == self.primary {
                for value in variable.values.values_mut() {
                    *value = from(color(TEAL));
                }
                variable.revision += 1;
            }
        }
        for component in &mut state.library.components {
            if component.id == self.button {
                component.base_classes = "rounded-full px-6 py-3".to_owned();
                component.revision += 1;
            }
        }
        state.library.assets.retain(|asset| asset.id != self.logo);
        let logo = self.logo.to_string();
        for snapshot in &mut state.artboards {
            snapshot.nodes.retain(|node| {
                !matches!(
                    node.props.get(&PropKey::new("assetId")),
                    Some(PropValue::String(text)) if text.value == logo
                )
            });
            snapshot.artboard.revision += 1;
        }
        state
    }
}

fn modes_of(state: &ProjectState, artboard: &ArtboardId) -> BTreeMap<CollectionId, ModeId> {
    state
        .artboard(artboard)
        .expect("the artboard exists")
        .artboard
        .modes
        .clone()
}

fn color_of(value: &VariableValue) -> &str {
    match value {
        VariableValue::Color(color) => &color.value,
        other => panic!("expected a color, got {other:?}"),
    }
}

fn font_of(value: &VariableValue) -> &str {
    match value {
        VariableValue::FontFamily(family) => &family.value,
        other => panic!("expected a font family, got {other:?}"),
    }
}

fn shadow_token_of(props: &BTreeMap<PropKey, PropValue>, key: &str) -> Option<VariableId> {
    match props.get(&PropKey::new(key)) {
        Some(PropValue::Shadows(shadows)) => shadows.value[0]
            .color_token
            .as_ref()
            .map(|token| token.variable_id.clone()),
        other => panic!("expected shadows at `{key}`, got {other:?}"),
    }
}

fn token_of(props: &BTreeMap<PropKey, PropValue>, key: &str) -> VariableId {
    match props.get(&PropKey::new(key)) {
        Some(PropValue::Token(token)) => token.variable_id.clone(),
        other => panic!("expected a token at `{key}`, got {other:?}"),
    }
}

fn reopened(history: History<MemorySnapshotStore>) -> History<MemorySnapshotStore> {
    History::open(history.into_store().reopen())
}

fn named(name: &str, author: &Actor, at: &str) -> NewCheckpoint {
    NewCheckpoint::named(name, author.clone(), at)
}

// ---- Checkpoints ----

#[test]
fn checkpoint_keeps_the_billing_flow_after_the_library_changes() {
    let fixture = billing();
    let author = person();
    let mut history = History::open(MemorySnapshotStore::new());
    let saved = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Billing v1", &author, SAVED_AT),
        )
        .unwrap();
    assert_eq!(saved.name, "Billing v1");
    assert_eq!(saved.author, author);
    assert!(!saved.automatic);
    assert!(saved.bytes > 0);
    assert_eq!(saved.changed_artboards.len(), 2);

    // The library moves on. Every asset still in use is already stored, so
    // the second checkpoint needs no asset bytes.
    let changed = fixture.changed();
    let second = history
        .create_checkpoint(&changed, &NoAssetBytes, named("Billing v2", &author, LATER))
        .unwrap();
    assert_eq!(second.changed_artboards.len(), 2);

    // A restart: a new process reads the same stored bytes.
    let history = reopened(history);
    let listed = history.list_checkpoints().unwrap();
    let names: Vec<&str> = listed.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Billing v2", "Billing v1"]);

    let old = history.load_state(&saved.id).unwrap();
    assert_eq!(old, fixture.state);

    // The original font.
    let light_modes = modes_of(&old, &fixture.light);
    let font = resolve_variable(&old.library, &fixture.font_body, &light_modes).unwrap();
    assert_eq!(font_of(&font), "Inter");
    let heading = old
        .artboard(&fixture.light)
        .unwrap()
        .node(&fixture.heading)
        .expect("the heading is kept");
    assert_eq!(token_of(&heading.props, "fontFamily"), fixture.font_body);

    // Both modes of the primary color, through its alias.
    let light = resolve_variable(&old.library, &fixture.primary, &light_modes).unwrap();
    assert_eq!(color_of(&light), INDIGO_LIGHT);
    let dark_modes = modes_of(&old, &fixture.dark);
    let dark = resolve_variable(&old.library, &fixture.primary, &dark_modes).unwrap();
    assert_eq!(color_of(&dark), INDIGO_DARK);

    // The original Button.
    let button = old.component(&fixture.button).expect("the Button is kept");
    assert_eq!(button.base_classes, BUTTON_CLASSES);

    // The removed image, with its bytes.
    let logo = old.asset(&fixture.logo).expect("the logo is kept");
    assert_eq!(history.asset_content(logo).unwrap(), LOGO_BYTES);
    for artboard in [&fixture.light, &fixture.dark] {
        let uses_logo = old.artboard(artboard).unwrap().nodes.iter().any(|node| {
            matches!(
                node.props.get(&PropKey::new("assetId")),
                Some(PropValue::String(text)) if text.value == fixture.logo.as_str()
            )
        });
        assert!(uses_logo, "the logo node is kept in {artboard}");
    }

    // And the current state really did change.
    let now = history.load_state(&second.id).unwrap();
    let primary = resolve_variable(&now.library, &fixture.primary, &light_modes).unwrap();
    assert_eq!(color_of(&primary), TEAL);
    assert!(now.asset(&fixture.logo).is_none());
    assert_eq!(
        history.load_library(&saved.id).unwrap(),
        fixture.state.library
    );
}

#[test]
fn agent_author_keeps_its_model_after_redeclaring() {
    let fixture = billing();
    let session = AgentSessionId::generate();
    let falcon = amber_falcon(&session, "gpt-6.3-astra", "high");
    let heron = cobalt_heron(&AgentSessionId::generate());
    let mut history = History::open(MemorySnapshotStore::new());
    let by_falcon = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Agent pass", &falcon, SAVED_AT),
        )
        .unwrap();

    // The same session declares another model: a new actor with the same
    // name and color.
    let redeclared = amber_falcon(&session, "gpt-6.3-astra-mini", "low");
    assert_ne!(redeclared.id, falcon.id);
    let by_redeclared = history
        .create_checkpoint(
            &fixture.changed(),
            &NoAssetBytes,
            named("Second pass", &redeclared, LATER),
        )
        .unwrap();
    let by_heron = history
        .create_checkpoint(
            &fixture.state,
            &NoAssetBytes,
            named("Review pass", &heron, LATER),
        )
        .unwrap();

    let history = reopened(history);
    let saved = history.checkpoint(&by_falcon.id).unwrap();
    assert_eq!(saved.author, falcon);
    let agent = saved.author.agent.as_ref().expect("an agent author");
    assert_eq!(saved.author.display_name, "Amber Falcon");
    assert_eq!(agent.client_kind, ClientKind::Codex);
    assert_eq!(agent.model, "gpt-6.3-astra");
    assert_eq!(agent.reasoning_effort, "high");
    assert_eq!(
        describe_actor(&saved.author),
        "Amber Falcon (Codex, gpt-6.3-astra, high)"
    );

    let second = history.checkpoint(&by_redeclared.id).unwrap();
    assert_eq!(
        describe_actor(&second.author),
        "Amber Falcon (Codex, gpt-6.3-astra-mini, low)"
    );

    let review = history.checkpoint(&by_heron.id).unwrap();
    assert_eq!(
        review.author.agent.as_ref().map(|agent| agent.client_kind),
        Some(ClientKind::ClaudeCode)
    );
    assert_eq!(
        describe_actor(&review.author),
        "Cobalt Heron (Claude Code, claude-sonnet-4-5, medium)"
    );
}

#[test]
fn incomplete_agent_identity_is_rejected() {
    let fixture = billing();
    let mut history = History::open(MemorySnapshotStore::new());

    let mut undeclared = amber_falcon(&AgentSessionId::generate(), "gpt-6.3-astra", "high");
    undeclared.agent = None;
    let error = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Nope", &undeclared, SAVED_AT),
        )
        .unwrap_err();
    assert_eq!(error.code(), ErrorCode::AgentIdentityRequired);

    let mut no_model = amber_falcon(&AgentSessionId::generate(), "gpt-6.3-astra", "high");
    if let Some(agent) = no_model.agent.as_mut() {
        agent.model.clear();
    }
    assert_eq!(
        validate_actor(&no_model).unwrap_err().code(),
        ErrorCode::AgentIdentityRequired
    );

    let mut one_word = cobalt_heron(&AgentSessionId::generate());
    one_word.display_name = "Heron".to_owned();
    assert!(validate_actor(&one_word).is_err());
    assert!(validate_actor(&person()).is_ok());
    assert!(history.list_checkpoints().unwrap().is_empty());
}

#[test]
fn unchanged_artboards_are_stored_once() {
    let fixture = billing();
    let mut state = fixture.state.clone();
    let template = state.artboards[0].clone();
    for index in 0..498u32 {
        let id = ArtboardId::generate();
        let mut copy = template.clone();
        copy.artboard.id = id.clone();
        copy.artboard.name = format!("Screen {index}");
        copy.artboard.x = 3000.0 + f64::from(index) * 1400.0;
        let fresh: BTreeMap<NodeId, NodeId> = copy
            .nodes
            .iter()
            .map(|node| (node.id.clone(), NodeId::generate()))
            .collect();
        for node in &mut copy.nodes {
            node.artboard_id = id.clone();
            node.id = fresh[&node.id].clone();
            node.parent_id = node.parent_id.as_ref().map(|parent| fresh[parent].clone());
        }
        state
            .artboards
            .push(ArtboardSnapshot::new(copy.artboard, copy.nodes));
    }
    let state = state.normalized();
    assert_eq!(state.artboards.len(), 500);
    let author = person();
    let mut history = History::open(MemorySnapshotStore::new());
    history
        .create_checkpoint(
            &state,
            &fixture.assets,
            named("All screens", &author, SAVED_AT),
        )
        .unwrap();
    let before = history.store().blob_count();

    // Three artboards change.
    let mut edited = state.clone();
    edited.project.document_revision += 1;
    let mut changed = Vec::new();
    for snapshot in edited.artboards.iter_mut().take(3) {
        snapshot.artboard.name.push_str(" (edited)");
        snapshot.artboard.revision += 1;
        changed.push(snapshot.artboard.id.clone());
    }
    let second = history
        .create_checkpoint(&edited, &NoAssetBytes, named("Three edits", &author, LATER))
        .unwrap();

    // Three artboards, the project record and the manifest.
    assert_eq!(history.store().blob_count(), before + 5);
    changed.sort();
    let mut reported = second.changed_artboards.clone();
    reported.sort();
    assert_eq!(reported, changed);
}

#[test]
fn deleting_a_checkpoint_reclaims_only_unshared_bytes() {
    let fixture = billing();
    let author = person();
    let mut history = History::open(MemorySnapshotStore::new());
    let first = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Billing v1", &author, SAVED_AT),
        )
        .unwrap();
    let second = history
        .create_checkpoint(
            &fixture.changed(),
            &NoAssetBytes,
            named("Billing v2", &author, LATER),
        )
        .unwrap();
    let listed = history.list_checkpoints().unwrap();
    let second_bytes = listed.iter().find(|c| c.id == second.id).unwrap().bytes;
    assert!(second_bytes > 0);

    let reclaimed = history.delete_checkpoint(&second.id).unwrap();
    assert_eq!(reclaimed, second_bytes);
    assert!(history.checkpoint(&second.id).is_err());

    // The first checkpoint is intact, logo bytes included.
    let old = history.load_state(&first.id).unwrap();
    assert_eq!(old, fixture.state);
    let logo = old.asset(&fixture.logo).unwrap();
    assert_eq!(history.asset_content(logo).unwrap(), LOGO_BYTES);

    // Deleting the last one leaves nothing behind.
    let all = history.store().blob_bytes();
    assert_eq!(history.delete_checkpoint(&first.id).unwrap(), all);
    assert_eq!(history.store().blob_count(), 0);
}

// ---- Compare and restore ----

#[test]
fn compare_lists_changed_artboards_and_definitions() {
    let fixture = billing();
    let author = person();
    let mut history = History::open(MemorySnapshotStore::new());
    let saved = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Billing v1", &author, SAVED_AT),
        )
        .unwrap();
    let version = VersionRef::Checkpoint(CheckpointVersion {
        checkpoint_id: saved.id.clone(),
    });

    let changed = fixture.changed();
    let comparison = history
        .compare(&version, &VersionRef::Current, &changed)
        .unwrap();
    assert_eq!(comparison.artboards.len(), 2);
    assert!(
        comparison
            .artboards
            .iter()
            .all(|change| change.change == ArtboardChangeKind::Changed)
    );
    assert_eq!(comparison.components, std::slice::from_ref(&fixture.button));
    let mut expected = vec![fixture.font_body.clone(), fixture.primary.clone()];
    expected.sort();
    assert_eq!(comparison.variables, expected);

    // Only moving an artboard reads as a move.
    let mut moved = fixture.state.clone();
    for snapshot in &mut moved.artboards {
        if snapshot.artboard.id == fixture.dark {
            snapshot.artboard.x += 200.0;
            snapshot.artboard.revision += 1;
        }
    }
    let comparison = history
        .compare(&version, &VersionRef::Current, &moved)
        .unwrap();
    assert_eq!(comparison.artboards.len(), 1);
    assert_eq!(comparison.artboards[0].artboard_id, fixture.dark);
    assert_eq!(comparison.artboards[0].change, ArtboardChangeKind::Moved);
    assert!(comparison.components.is_empty());
    assert!(comparison.variables.is_empty());
}

#[test]
fn restore_saves_the_outgoing_state_and_advances_the_generation() {
    let fixture = billing();
    let author = person();
    let editor = cobalt_heron(&AgentSessionId::generate());
    let mut history = History::open(MemorySnapshotStore::new());
    let saved = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Billing v1", &author, SAVED_AT),
        )
        .unwrap();
    let changed = fixture.changed();

    let plan = history
        .plan_restore(&saved.id, &changed, vec![editor.clone()])
        .unwrap();
    assert_eq!(plan.expected_generation, changed.project.generation);
    assert_eq!(plan.active_editors, [editor]);
    let mut affected = plan.affected_artboards.clone();
    affected.sort();
    let mut both = vec![fixture.light.clone(), fixture.dark.clone()];
    both.sort();
    assert_eq!(affected, both);

    // A plan made against another generation is refused.
    let stale = history
        .restore(
            RestoreRequest {
                checkpoint_id: saved.id.clone(),
                expected_generation: plan.expected_generation + 1,
                operation_id: OperationId::generate(),
                actor: author.clone(),
                at: LATER.to_owned(),
            },
            &changed,
            &NoAssetBytes,
        )
        .unwrap_err();
    assert_eq!(stale.code(), ErrorCode::StaleGeneration);
    assert_eq!(history.list_checkpoints().unwrap().len(), 1);

    let restored = history
        .restore(
            RestoreRequest {
                checkpoint_id: saved.id.clone(),
                expected_generation: plan.expected_generation,
                operation_id: OperationId::generate(),
                actor: author.clone(),
                at: LATER.to_owned(),
            },
            &changed,
            &NoAssetBytes,
        )
        .unwrap();
    assert_eq!(
        restored.state.project.generation,
        changed.project.generation + 1
    );
    assert!(restored.state.project.library_revision > changed.project.library_revision);
    let light_modes = modes_of(&restored.state, &fixture.light);
    let primary =
        resolve_variable(&restored.state.library, &fixture.primary, &light_modes).unwrap();
    assert_eq!(color_of(&primary), INDIGO_LIGHT);
    assert!(restored.state.asset(&fixture.logo).is_some());

    // The outgoing state was saved automatically, by the restorer.
    assert!(restored.saved.automatic);
    assert_eq!(restored.saved.name, "Before restoring Billing v1");
    assert_eq!(restored.saved.author, author);
    let outgoing = history.load_state(&restored.saved.id).unwrap();
    assert_eq!(outgoing, changed);

    // History stays linear: the restore is the next entry.
    assert_eq!(restored.entry.sequence, 1);
    assert_eq!(restored.entry.actor, author);
    assert_eq!(restored.entry.label.as_deref(), Some("Restored Billing v1"));
    assert!(!restored.entry.undoable);
    assert_eq!(restored.entry.generation, restored.state.project.generation);
    let listed = history.list_checkpoints().unwrap();
    assert_eq!(listed.len(), 2);
    assert_eq!(listed[0].id, restored.saved.id);
}

// ---- Recover ----

#[test]
fn recover_with_the_current_library_imports_only_what_is_missing() {
    let fixture = billing();
    let author = person();
    let mut history = History::open(MemorySnapshotStore::new());
    let saved = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Billing v1", &author, SAVED_AT),
        )
        .unwrap();
    let current = fixture.changed();

    let recovery = history
        .recover(
            &RecoverRequest {
                checkpoint_id: saved.id.clone(),
                artboard_id: fixture.light.clone(),
                page_id: fixture.page.clone(),
                mode: RecoverMode::UseCurrentLibrary,
            },
            &current,
        )
        .unwrap();

    // The logo is gone today, so it is imported under a new ID, listed
    // first. Everything that only changed uses today's version.
    let first = &recovery.bindings[0];
    assert_eq!(first.kind, DependencyKind::Asset);
    assert_eq!(first.status, BindingStatus::Missing);
    assert_eq!(first.action, BindingAction::Imported);
    let imported_logo = AssetId::parse(first.imported_id.as_deref().unwrap()).unwrap();
    assert_ne!(imported_logo, fixture.logo);
    assert_eq!(recovery.imported().count(), 1);
    let kept: Vec<_> = recovery.bindings[1..]
        .iter()
        .map(|binding| (binding.kind, binding.status, binding.action))
        .collect();
    assert!(kept.contains(&(
        DependencyKind::Variable,
        BindingStatus::Changed,
        BindingAction::UsesCurrent
    )));
    assert!(kept.contains(&(
        DependencyKind::Component,
        BindingStatus::Changed,
        BindingAction::UsesCurrent
    )));

    // Imports come first, then the artboard and its nodes.
    match &recovery.ops[0] {
        Op::AddAsset(add) => {
            assert_eq!(add.asset.id, imported_logo);
            assert_eq!(add.asset.sha256, sha256_hex(LOGO_BYTES));
        }
        other => panic!("expected the logo import first, got {other:?}"),
    }
    let insert = recovery
        .ops
        .iter()
        .find_map(|op| match op {
            Op::InsertNodes(insert) => Some(insert),
            _ => None,
        })
        .expect("nodes are inserted");
    assert_eq!(insert.parent.artboard_id, recovery.artboard_id);
    assert_eq!(insert.nodes.len(), 4);
    let heading = insert
        .nodes
        .iter()
        .find(|node| node.id.as_ref() == recovery.node_ids.get(&fixture.heading))
        .expect("the heading is copied");
    assert_eq!(token_of(&heading.props, "fontFamily"), fixture.font_body);
    let pay = insert
        .nodes
        .iter()
        .find(|node| node.instance.is_some())
        .unwrap();
    assert_eq!(pay.instance.as_ref().unwrap().component_id, fixture.button);
    assert_eq!(token_of(&pay.props, "background"), fixture.primary);
    assert_eq!(
        shadow_token_of(&pay.props, "boxShadow"),
        Some(fixture.primary.clone())
    );
    let logo = insert
        .nodes
        .iter()
        .find(|node| node.props.contains_key(&PropKey::new("assetId")))
        .unwrap();
    assert_eq!(
        logo.props.get(&PropKey::new("assetId")),
        Some(&PropValue::String(delight_protocol::StringValue {
            value: imported_logo.to_string(),
        }))
    );
    // Parents come before children.
    let root = insert.nodes[0].id.clone();
    assert!(insert.nodes[0].parent_id.is_none());
    assert!(insert.nodes[1..].iter().all(|node| node.parent_id == root));

    // Placed to the right of everything on the page, never over it.
    let created = recovery
        .ops
        .iter()
        .find_map(|op| match op {
            Op::CreateArtboard(create) => Some(create),
            _ => None,
        })
        .unwrap();
    assert_eq!(created.id.as_ref(), Some(&recovery.artboard_id));
    assert_eq!(created.x, 1400.0 + 1280.0 + 80.0);
    assert_eq!(created.name, "Billing (Light) (Billing v1)");

    let request = recovery.write_request(
        current.project.id.clone(),
        OperationId::generate(),
        Some("Recovering Billing (Light)".to_owned()),
    );
    assert_eq!(request.expect.generation, current.project.generation);
    assert_eq!(
        request.expect.library,
        Some(current.project.library_revision)
    );
    assert_eq!(
        request.expect.document,
        Some(current.project.document_revision)
    );
    assert!(!request.dry_run);
}

#[test]
fn recover_preserving_appearance_imports_changes_without_touching_the_library() {
    let fixture = billing();
    let author = person();
    let mut history = History::open(MemorySnapshotStore::new());
    let saved = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Billing v1", &author, SAVED_AT),
        )
        .unwrap();
    let current = fixture.changed();

    let recovery = history
        .recover(
            &RecoverRequest {
                checkpoint_id: saved.id.clone(),
                artboard_id: fixture.dark.clone(),
                page_id: fixture.page.clone(),
                mode: RecoverMode::PreserveAppearance,
            },
            &current,
        )
        .unwrap();

    // The live library is never overwritten.
    for op in &recovery.ops {
        assert!(
            matches!(
                op,
                Op::CreateVariable(_)
                    | Op::CreateComponent(_)
                    | Op::AddAsset(_)
                    | Op::CreateArtboard(_)
                    | Op::InsertNodes(_)
            ),
            "unexpected op {op:?}"
        );
    }

    // Imports are listed before anything else, each under a new ID.
    let first_kept = recovery
        .bindings
        .iter()
        .position(|binding| binding.action != BindingAction::Imported)
        .unwrap_or(recovery.bindings.len());
    assert!(
        recovery.bindings[first_kept..]
            .iter()
            .all(|binding| binding.action != BindingAction::Imported)
    );
    let imported = |id: &str| {
        recovery
            .bindings
            .iter()
            .find(|binding| binding.id == id)
            .unwrap_or_else(|| panic!("`{id}` is listed"))
    };
    let font = imported(fixture.font_body.as_str());
    assert_eq!(font.action, BindingAction::Imported);
    assert_eq!(font.status, BindingStatus::Changed);
    assert_eq!(font.imported_name.as_deref(), Some("font.body.recovered"));
    let font_id = VariableId::parse(font.imported_id.as_deref().unwrap()).unwrap();
    let primary = imported(fixture.primary.as_str());
    assert_eq!(primary.action, BindingAction::Imported);
    let primary_id = VariableId::parse(primary.imported_id.as_deref().unwrap()).unwrap();
    let button = imported(fixture.button.as_str());
    assert_eq!(button.action, BindingAction::Imported);
    assert_eq!(button.imported_name.as_deref(), Some("ButtonRecovered"));
    let button_id = ComponentId::parse(button.imported_id.as_deref().unwrap()).unwrap();
    let logo = imported(fixture.logo.as_str());
    assert_eq!(logo.status, BindingStatus::Missing);
    // The unchanged primitive the primary color aliases stays shared.
    assert!(
        recovery
            .bindings
            .iter()
            .all(|binding| binding.id != fixture.indigo.as_str())
    );

    // The imported primary color still aliases the shared primitive, so
    // the copy looks as it did in both modes.
    let created_primary = recovery
        .ops
        .iter()
        .find_map(|op| match op {
            Op::CreateVariable(create) if create.id.as_ref() == Some(&primary_id) => Some(create),
            _ => None,
        })
        .expect("the primary color is imported");
    assert_eq!(created_primary.name, "action.primary.recovered");
    assert_eq!(created_primary.values.len(), 2);
    assert!(created_primary.values.values().all(
        |value| matches!(value, VariableValue::Alias(alias) if alias.variable_id == fixture.indigo)
    ));
    let created_button = recovery
        .ops
        .iter()
        .find_map(|op| match op {
            Op::CreateComponent(create) => Some(create),
            _ => None,
        })
        .unwrap();
    assert_eq!(created_button.definition.id, button_id);
    assert_eq!(created_button.definition.base_classes, BUTTON_CLASSES);

    // The copy's nodes point at the imports.
    let insert = recovery
        .ops
        .iter()
        .find_map(|op| match op {
            Op::InsertNodes(insert) => Some(insert),
            _ => None,
        })
        .unwrap();
    let pay = insert
        .nodes
        .iter()
        .find(|node| node.instance.is_some())
        .unwrap();
    assert_eq!(pay.instance.as_ref().unwrap().component_id, button_id);
    assert_eq!(token_of(&pay.props, "background"), primary_id);
    assert_eq!(shadow_token_of(&pay.props, "boxShadow"), Some(primary_id));
    let heading = insert
        .nodes
        .iter()
        .find(|node| node.props.contains_key(&PropKey::new("fontFamily")))
        .unwrap();
    assert_eq!(token_of(&heading.props, "fontFamily"), font_id);

    // The dark mode choice carries over.
    let created = recovery
        .ops
        .iter()
        .find_map(|op| match op {
            Op::CreateArtboard(create) => Some(create),
            _ => None,
        })
        .unwrap();
    assert_eq!(created.modes, modes_of(&current, &fixture.dark));
}

#[test]
fn recover_into_a_missing_page_is_refused() {
    let fixture = billing();
    let author = person();
    let mut history = History::open(MemorySnapshotStore::new());
    let saved = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Billing v1", &author, SAVED_AT),
        )
        .unwrap();
    let error = history
        .recover(
            &RecoverRequest {
                checkpoint_id: saved.id,
                artboard_id: fixture.light.clone(),
                page_id: PageId::generate(),
                mode: RecoverMode::UseCurrentLibrary,
            },
            &fixture.state,
        )
        .unwrap_err();
    assert_eq!(error.code(), ErrorCode::NotFound);
}

// ---- Activity ----

fn write(
    actor: &Actor,
    artboard: &ArtboardId,
    node: &NodeId,
    change: TouchKind,
    props: &[&str],
) -> NewEntry {
    NewEntry {
        operation_id: OperationId::generate(),
        actor: actor.clone(),
        label: Some("Editing the heading".to_owned()),
        at: LATER.to_owned(),
        generation: 1,
        document_revision: 1,
        library_revision: 1,
        artboards: BTreeMap::from([(artboard.clone(), 2)]),
        summary: ChangeSummary {
            created: u32::from(change == TouchKind::Created),
            updated: u32::from(change == TouchKind::Updated),
            deleted: u32::from(change == TouchKind::Deleted),
            artboard_ids: vec![artboard.clone()],
            component_ids: Vec::new(),
            variable_ids: Vec::new(),
        },
        undoable: true,
        touched: vec![TouchedNode {
            node_id: node.clone(),
            artboard_id: artboard.clone(),
            change,
            props: props.iter().map(|key| PropKey::new(*key)).collect(),
        }],
    }
}

#[test]
fn activity_answers_who_changed_what() {
    let fixture = billing();
    let session = AgentSessionId::generate();
    let falcon = amber_falcon(&session, "gpt-6.3-astra", "high");
    let redeclared = amber_falcon(&session, "gpt-6.3-astra-mini", "low");
    let heron = cobalt_heron(&AgentSessionId::generate());
    let node = fixture.heading.clone();
    let mut history = History::open(MemorySnapshotStore::new());

    let first = history
        .record_write(write(
            &falcon,
            &fixture.light,
            &node,
            TouchKind::Created,
            &["fontFamily", "text"],
        ))
        .unwrap();
    let second = history
        .record_write(write(
            &heron,
            &fixture.light,
            &node,
            TouchKind::Updated,
            &["color"],
        ))
        .unwrap();
    let third = history
        .record_write(write(
            &redeclared,
            &fixture.light,
            &node,
            TouchKind::Updated,
            &["fontFamily"],
        ))
        .unwrap();
    assert_eq!([first.sequence, second.sequence, third.sequence], [1, 2, 3]);

    let history = reopened(history);

    // Who last changed the node, and each property.
    let last = history.last_change_to_node(&node).unwrap().unwrap();
    assert_eq!(last.actor, redeclared);
    let font = history
        .last_change_to_property(&node, &PropKey::new("fontFamily"))
        .unwrap()
        .unwrap();
    assert_eq!(
        describe_actor(&font.actor),
        "Amber Falcon (Codex, gpt-6.3-astra-mini, low)"
    );
    let color = history
        .last_change_to_property(&node, &PropKey::new("color"))
        .unwrap()
        .unwrap();
    assert_eq!(color.actor, heron);
    let text = history
        .last_change_to_property(&node, &PropKey::new("text"))
        .unwrap()
        .unwrap();
    assert_eq!(text.actor, falcon);
    assert!(
        history
            .last_change_to_property(&node, &PropKey::new("opacity"))
            .unwrap()
            .is_none()
    );

    // By actor, which pins one model, and by client kind.
    let by_falcon = history
        .activity(
            &ActivityQuery {
                actor_id: Some(falcon.id.clone()),
                ..ActivityQuery::default()
            },
            None,
        )
        .unwrap();
    assert_eq!(by_falcon.entries.len(), 1);
    assert_eq!(by_falcon.entries[0].sequence, 1);
    let by_codex = history
        .activity(
            &ActivityQuery {
                client_kind: Some(ClientKind::Codex),
                ..ActivityQuery::default()
            },
            None,
        )
        .unwrap();
    let sequences: Vec<u64> = by_codex
        .entries
        .iter()
        .map(|entry| entry.sequence)
        .collect();
    assert_eq!(sequences, [3, 1]);
    let by_claude = history
        .activity(
            &ActivityQuery {
                client_kind: Some(ClientKind::ClaudeCode),
                ..ActivityQuery::default()
            },
            None,
        )
        .unwrap();
    assert_eq!(by_claude.entries.len(), 1);
    assert_eq!(by_claude.entries[0].actor, heron);

    // By artboard and operation.
    let on_dark = history
        .activity(
            &ActivityQuery {
                artboard_id: Some(fixture.dark.clone()),
                ..ActivityQuery::default()
            },
            None,
        )
        .unwrap();
    assert!(on_dark.entries.is_empty());
    let by_operation = history
        .activity(
            &ActivityQuery {
                operation_id: Some(second.operation_id.clone()),
                ..ActivityQuery::default()
            },
            None,
        )
        .unwrap();
    assert_eq!(by_operation.entries, [second]);

    // Paging, newest first.
    let query = ActivityQuery {
        limit: Some(2),
        ..ActivityQuery::default()
    };
    let page = history.activity(&query, None).unwrap();
    let sequences: Vec<u64> = page.entries.iter().map(|entry| entry.sequence).collect();
    assert_eq!(sequences, [3, 2]);
    let cursor = page.next_cursor.expect("one more page");
    let rest = history.activity(&query, Some(&cursor)).unwrap();
    assert_eq!(rest.entries, [first]);
    assert!(rest.next_cursor.is_none());
}

#[test]
fn activity_sequence_and_identity_are_checked() {
    let fixture = billing();
    let mut history = History::open(MemorySnapshotStore::new());
    let mut anonymous = cobalt_heron(&AgentSessionId::generate());
    anonymous.agent = None;
    let error = history
        .record_write(write(
            &anonymous,
            &fixture.light,
            &fixture.heading,
            TouchKind::Updated,
            &["color"],
        ))
        .unwrap_err();
    assert_eq!(error.code(), ErrorCode::AgentIdentityRequired);
    assert!(
        history
            .activity(&ActivityQuery::default(), None)
            .unwrap()
            .entries
            .is_empty()
    );
}

#[test]
fn recover_carries_prototype_links_that_still_lead_somewhere() {
    use delight_protocol::{Action, Interaction, Navigate, TargetNode, Trigger};

    let click = |action: Action| Interaction {
        trigger: Trigger::Click,
        action,
        intent: None,
    };
    let go_to = |screen: &ArtboardId| {
        click(Action::Navigate(Navigate {
            artboard_id: screen.clone(),
            transition: None,
        }))
    };
    let show = |layer: &NodeId| {
        click(Action::Show(TargetNode {
            node_id: layer.clone(),
        }))
    };

    let mut fixture = billing();
    let (light, dark, heading) = (
        fixture.light.clone(),
        fixture.dark.clone(),
        fixture.heading.clone(),
    );
    let board = fixture
        .state
        .artboards
        .iter_mut()
        .find(|snapshot| snapshot.artboard.id == light)
        .unwrap();
    let pay = board
        .nodes
        .iter()
        .find(|node| node.name == "Pay")
        .unwrap()
        .id
        .clone();
    board
        .nodes
        .iter_mut()
        .find(|node| node.id == heading)
        .unwrap()
        .interactions = vec![
        go_to(&dark),
        go_to(&light),
        go_to(&ArtboardId::generate()),
        show(&pay),
        show(&NodeId::generate()),
    ];

    let author = person();
    let mut history = History::open(MemorySnapshotStore::new());
    let saved = history
        .create_checkpoint(
            &fixture.state,
            &fixture.assets,
            named("Billing with links", &author, SAVED_AT),
        )
        .unwrap();
    let recovery = history
        .recover(
            &RecoverRequest {
                checkpoint_id: saved.id,
                artboard_id: light.clone(),
                page_id: fixture.page.clone(),
                mode: RecoverMode::UseCurrentLibrary,
            },
            &fixture.state,
        )
        .unwrap();
    let insert = recovery
        .ops
        .iter()
        .find_map(|op| match op {
            Op::InsertNodes(insert) => Some(insert),
            _ => None,
        })
        .expect("nodes are inserted");
    let copied = insert
        .nodes
        .iter()
        .find(|node| node.id.as_ref() == recovery.node_ids.get(&heading))
        .expect("the heading is copied");
    // The link to the other screen stays, the link to the artboard itself
    // and to its Pay button point at the copies, and links to a screen and
    // a layer that never existed are left out.
    assert_eq!(
        copied.interactions,
        vec![
            go_to(&dark),
            go_to(&recovery.artboard_id),
            show(&recovery.node_ids[&pay]),
        ]
    );
}
