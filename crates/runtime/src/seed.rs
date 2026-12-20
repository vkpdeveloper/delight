//! New projects: a blank one, and the seeded Atom project used by tests and
//! by the Mac Mini runs (`cargo run -p delight-runtime --example seed_atom`).

use crate::runtime::system_actor;
use delight_engine::now_rfc3339;
use delight_protocol::sync::{
    ArtboardChanged, AssetChanged, Change, CollectionChanged, ComponentChanged, NodeChanged,
    PageChanged, PolicyChanged, VariableChanged,
};
use delight_protocol::{
    Actor, Artboard, ArtboardId, CheckNotRun, CheckStatus, CheckSummary, ComponentId, Enforcement,
    FORMAT_VERSION, InstanceData, Library, Node, NodeId, NodeKind, NumberValue, OperationId, Page,
    PageId, Policy, Project, ProjectId, PropKey, PropValue, ProtocolError, RULES, RuleConfig,
    RuleLevel, ScalarValue, StringValue, TokenRef, Unit, VariableId, WriteResult,
};
use delight_store::{OpenOptions, Store};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The Atom project's fixed IDs, so tests and scripts can name them.
pub mod atom {
    pub const PROJECT: &str = "prj_atom0000001";
    pub const FILE: &str = "atom.delight";
    pub const PAGE_SCREENS: &str = "pg_screens0001";
    pub const ARTBOARD_PROFILE: &str = "ab_profile0001";
    pub const ARTBOARD_SETTINGS: &str = "ab_settings001";
    pub const ARTBOARD_BILLING: &str = "ab_billing0001";
    pub const PROFILE_MAIN: &str = "n_profilemain1";
    pub const PROFILE_NAME: &str = "n_profilename1";
    pub const PROFILE_BUTTON: &str = "n_profilebtn01";
    pub const SETTINGS_MAIN: &str = "n_settingsmain";
    pub const SETTINGS_TITLE: &str = "n_settingstitl";
    pub const SETTINGS_BUTTON: &str = "n_settingsbtn1";
    pub const BILLING_MAIN: &str = "n_billingmain1";
    pub const BILLING_TITLE: &str = "n_billingtitle";
    pub const BILLING_BUTTON: &str = "n_billingbtn01";
}

/// The rules a new project starts with: `valid-structure` blocks, the rest
/// warn.
pub fn default_policy() -> Policy {
    Policy {
        enforcement: Enforcement::Guided,
        rules: RULES
            .iter()
            .map(|rule| RuleConfig {
                rule: (*rule).into(),
                level: if *rule == "valid-structure" {
                    RuleLevel::Blocking
                } else {
                    RuleLevel::Warning
                },
                allow: Vec::new(),
            })
            .collect(),
    }
}

fn library_changes(library: &Library) -> Vec<Change> {
    let mut changes = Vec::new();
    changes.extend(
        library
            .collections
            .iter()
            .cloned()
            .map(|collection| Change::CollectionUpserted(CollectionChanged { collection })),
    );
    changes.extend(
        library
            .variables
            .iter()
            .cloned()
            .map(|variable| Change::VariableUpserted(VariableChanged { variable })),
    );
    changes.extend(library.components.iter().cloned().map(|component| {
        Change::ComponentUpserted(ComponentChanged {
            component: Box::new(component),
        })
    }));
    changes.extend(
        library
            .assets
            .iter()
            .cloned()
            .map(|asset| Change::AssetUpserted(AssetChanged { asset })),
    );
    changes
}

/// Creates `path` holding `project`, then commits `changes` as the system
/// in one transaction at document revision 1.
fn bootstrap(
    path: &Path,
    project: &Project,
    changes: Vec<Change>,
    library_revision: u64,
    author: &Actor,
    options: &OpenOptions,
) -> Result<(), ProtocolError> {
    let mut store = Store::create(path, project, options)?;
    let operation_id = OperationId::generate();
    let artboards = changes
        .iter()
        .filter_map(|change| match change {
            Change::ArtboardUpserted(changed) => {
                Some((changed.artboard.id.clone(), changed.artboard.revision))
            }
            _ => None,
        })
        .collect();
    let system = system_actor();
    let result = WriteResult {
        project_id: project.id.clone(),
        operation_id: operation_id.clone(),
        actor_id: system.id.clone(),
        generation: 0,
        document_revision: 1,
        library_revision,
        artboards,
        created: Vec::new(),
        checks: CheckSummary {
            structure: CheckStatus::Passed,
            shadcn: CheckStatus::Unavailable(CheckNotRun {
                reason: "lint_runner_missing".into(),
            }),
            visual: CheckStatus::Unavailable(CheckNotRun {
                reason: "render_unavailable".into(),
            }),
        },
        replayed: false,
        link: format!("/p/{}", project.id),
        dry_run: None,
    };
    let mut actors = vec![system.clone()];
    if author.id != system.id {
        actors.push(author.clone());
    }
    store.commit(&delight_store::Commit {
        receipt: delight_store::Receipt {
            operation_id,
            actor_id: system.id,
            request_hash: "seed".into(),
            committed_at: now_rfc3339(),
            result,
        },
        expected: None,
        changes,
        history: None,
        actors,
        asset_content: Vec::new(),
    })?;
    Ok(())
}

fn new_project(id: ProjectId, name: &str) -> Project {
    let now = now_rfc3339();
    Project {
        id,
        name: name.to_owned(),
        format_version: FORMAT_VERSION,
        generation: 0,
        document_revision: 0,
        library_revision: 0,
        created_at: now.clone(),
        updated_at: now,
    }
}

/// A new project with one empty page, and the starter library and tokens
/// when `starter` is set.
pub fn create_blank(
    path: &Path,
    name: &str,
    starter: bool,
    author: &Actor,
    options: &OpenOptions,
) -> Result<(), ProtocolError> {
    let project = new_project(ProjectId::generate(), name);
    let mut changes = Vec::new();
    let mut library_revision = 0;
    if starter {
        changes.extend(library_changes(&delight_starter::library()));
        library_revision = 1;
    }
    changes.push(Change::PolicyUpdated(PolicyChanged {
        policy: default_policy(),
    }));
    changes.push(Change::PageUpserted(PageChanged {
        page: Page {
            id: PageId::generate(),
            name: "Page 1".into(),
            order: "a0".into(),
        },
    }));
    bootstrap(path, &project, changes, library_revision, author, options)
}

fn number(value: f64) -> PropValue {
    PropValue::Number(NumberValue {
        value,
        unit: Unit::Px,
    })
}

fn string(value: &str) -> PropValue {
    PropValue::String(StringValue {
        value: value.into(),
    })
}

fn token(name: &str) -> PropValue {
    let variable_id = delight_starter::variable_id(name)
        .unwrap_or_else(|| VariableId(format!("var_missing{}", name.replace('-', ""))));
    PropValue::Token(TokenRef { variable_id })
}

fn props(entries: Vec<(&str, PropValue)>) -> BTreeMap<PropKey, PropValue> {
    entries
        .into_iter()
        .map(|(key, value)| (PropKey::new(key), value))
        .collect()
}

fn node(
    id: &str,
    artboard: &str,
    parent: Option<&str>,
    order: &str,
    kind: NodeKind,
    name: &str,
    props: BTreeMap<PropKey, PropValue>,
) -> Node {
    Node {
        id: NodeId(id.into()),
        artboard_id: ArtboardId(artboard.into()),
        parent_id: parent.map(|parent| NodeId(parent.into())),
        order: order.into(),
        kind,
        name: name.into(),
        visible: true,
        locked: false,
        props,
        instance: None,
        slot: None,
        last_edited_by: None,
        last_edited_revision: 1,
        interactions: Vec::new(),
    }
}

fn main_frame(id: &str, artboard: &str) -> Node {
    node(
        id,
        artboard,
        None,
        "a0",
        NodeKind::Frame,
        "Main",
        props(vec![
            ("tag", string("main")),
            ("layout", string("flex")),
            ("direction", string("column")),
            ("gap", number(16.0)),
            ("paddingTop", number(24.0)),
            ("paddingRight", number(24.0)),
            ("paddingBottom", number(24.0)),
            ("paddingLeft", number(24.0)),
            ("fill", token("background")),
        ]),
    )
}

fn heading(id: &str, artboard: &str, parent: &str, text: &str) -> Node {
    node(
        id,
        artboard,
        Some(parent),
        "a0",
        NodeKind::Text,
        text,
        props(vec![
            ("tag", string("h1")),
            ("content", string(text)),
            ("fontSize", number(24.0)),
            ("color", token("foreground")),
        ]),
    )
}

fn button(id: &str, artboard: &str, parent: &str, label: &str, variant: &str) -> Node {
    let component_id = delight_starter::component("Button")
        .map(|component| component.id.clone())
        .unwrap_or_else(|| ComponentId("cmp_starterButton".into()));
    let mut button = node(
        id,
        artboard,
        Some(parent),
        "a1",
        NodeKind::Instance,
        label,
        BTreeMap::new(),
    );
    button.instance = Some(InstanceData {
        component_id,
        variants: [
            ("variant".to_owned(), variant.to_owned()),
            ("size".to_owned(), "default".to_owned()),
        ]
        .into_iter()
        .collect(),
        props: [("label".to_owned(), ScalarValue::String(label.to_owned()))]
            .into_iter()
            .collect(),
    });
    button
}

fn artboard(id: &str, name: &str, order: &str, x: f64) -> Artboard {
    Artboard {
        id: ArtboardId(id.into()),
        page_id: PageId(atom::PAGE_SCREENS.into()),
        name: name.into(),
        order: order.into(),
        x,
        y: 0.0,
        width: 390.0,
        height: 844.0,
        revision: 1,
        modes: BTreeMap::new(),
        locked: false,
        last_edited_by: None,
        flow: None,
    }
}

/// Writes the Atom project to `dir/atom.delight`: the starter library and
/// tokens, and a Screens page with Profile, Settings and Billing artboards,
/// each a main frame with a heading and a linked Button. Fails if the file
/// already exists.
pub fn seed_atom(dir: &Path) -> Result<PathBuf, ProtocolError> {
    std::fs::create_dir_all(dir).map_err(|error| {
        ProtocolError::new(
            delight_protocol::ErrorCode::Io,
            format!("Could not make {}: {error}", dir.display()),
        )
    })?;
    let path = dir.join(atom::FILE);
    let project = new_project(ProjectId(atom::PROJECT.into()), "Atom");
    let mut changes = library_changes(&delight_starter::library());
    changes.push(Change::PolicyUpdated(PolicyChanged {
        policy: default_policy(),
    }));
    changes.push(Change::PageUpserted(PageChanged {
        page: Page {
            id: PageId(atom::PAGE_SCREENS.into()),
            name: "Screens".into(),
            order: "a0".into(),
        },
    }));
    let boards = [
        artboard(atom::ARTBOARD_PROFILE, "Profile", "a0", 0.0),
        artboard(atom::ARTBOARD_SETTINGS, "Settings", "a1", 480.0),
        artboard(atom::ARTBOARD_BILLING, "Billing", "a2", 960.0),
    ];
    changes.extend(
        boards
            .into_iter()
            .map(|artboard| Change::ArtboardUpserted(ArtboardChanged { artboard })),
    );
    let nodes = [
        main_frame(atom::PROFILE_MAIN, atom::ARTBOARD_PROFILE),
        heading(
            atom::PROFILE_NAME,
            atom::ARTBOARD_PROFILE,
            atom::PROFILE_MAIN,
            "Ada Lovelace",
        ),
        button(
            atom::PROFILE_BUTTON,
            atom::ARTBOARD_PROFILE,
            atom::PROFILE_MAIN,
            "Upgrade plan",
            "default",
        ),
        main_frame(atom::SETTINGS_MAIN, atom::ARTBOARD_SETTINGS),
        heading(
            atom::SETTINGS_TITLE,
            atom::ARTBOARD_SETTINGS,
            atom::SETTINGS_MAIN,
            "Settings",
        ),
        button(
            atom::SETTINGS_BUTTON,
            atom::ARTBOARD_SETTINGS,
            atom::SETTINGS_MAIN,
            "Save changes",
            "default",
        ),
        main_frame(atom::BILLING_MAIN, atom::ARTBOARD_BILLING),
        heading(
            atom::BILLING_TITLE,
            atom::ARTBOARD_BILLING,
            atom::BILLING_MAIN,
            "Billing",
        ),
        button(
            atom::BILLING_BUTTON,
            atom::ARTBOARD_BILLING,
            atom::BILLING_MAIN,
            "Update card",
            "outline",
        ),
    ];
    changes.extend(
        nodes
            .into_iter()
            .map(|node| Change::NodeUpserted(NodeChanged { node })),
    );
    bootstrap(
        &path,
        &project,
        changes,
        delight_starter::STARTER_REVISION,
        &system_actor(),
        &OpenOptions::default(),
    )?;
    Ok(path)
}
