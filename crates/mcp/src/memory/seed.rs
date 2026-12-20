//! The Atom project the in-memory stand-in starts with: a Profile and a
//! Settings artboard on the Screens page, an empty Billing page, a light and
//! dark theme, and Button, Card and Avatar components.

use super::state::ProjectState;
use crate::util::now_rfc3339;
use delight_protocol::mcp::SharedSelection;
use delight_protocol::{
    Actor, ActorId, ActorKind, Artboard, ArtboardId, CollectionId, ColorValue, ComponentDefinition,
    ComponentId, ComponentPropType, ComponentProperty, ComponentSource, DesignLink, Enforcement,
    InstanceData, Issue, IssueId, IssueSource, IssueStatus, Library, Mode, ModeId, Node, NodeId,
    NodeKind, NumberValue, Op, OverrideRules, Page, PageId, PatchNode, Policy, Project, ProjectId,
    PropKey, PropValue, RULES, RuleConfig, RuleLevel, ScalarValue, Severity, SlotDefinition,
    StringValue, SuggestedFix, TokenRef, Unit, Variable, VariableCollection, VariableId,
    VariableTier, VariableType, VariableValue, VariantAxis, VariantOption,
};
use std::collections::BTreeMap;

pub const PROJECT: &str = "prj_atom0000001";
pub const PAGE_SCREENS: &str = "pg_screens0001";
pub const PAGE_BILLING: &str = "pg_billing0001";
pub const ARTBOARD_PROFILE: &str = "ab_profile0001";
pub const ARTBOARD_SETTINGS: &str = "ab_settings001";
pub const COLLECTION_THEME: &str = "col_theme00001";
pub const MODE_LIGHT: &str = "mode_light0001";
pub const MODE_DARK: &str = "mode_dark00001";
pub const VAR_BLUE_500: &str = "var_blue500001";
pub const VAR_BLUE_300: &str = "var_blue300001";
pub const VAR_PRIMARY: &str = "var_primary001";
pub const VAR_FOREGROUND: &str = "var_foreground1";
pub const VAR_BACKGROUND: &str = "var_background1";
pub const VAR_RADIUS: &str = "var_radius0001";
pub const COMPONENT_BUTTON: &str = "cmp_button00001";
pub const COMPONENT_CARD: &str = "cmp_card0000001";
pub const COMPONENT_AVATAR: &str = "cmp_avatar00001";
pub const NODE_ROOT: &str = "n_root00000001";
pub const NODE_AVATAR: &str = "n_avatar000001";
pub const NODE_NAME: &str = "n_name00000001";
pub const NODE_CARD: &str = "n_card00000001";
pub const NODE_CARD_TITLE: &str = "n_cardtitle001";
pub const NODE_CARD_BODY: &str = "n_cardbody0001";
pub const NODE_CARD_NOTE: &str = "n_cardnote0001";
pub const NODE_UPGRADE: &str = "n_button000001";
pub const NODE_FOOTER: &str = "n_footer000001";
pub const NODE_SIGN_OUT: &str = "n_button000002";
pub const NODE_SETTINGS_ROOT: &str = "n_setroot00001";
pub const NODE_SETTINGS_SAVE: &str = "n_setsave00001";
pub const ISSUE_RAW_COLOR: &str = "iss_rawcolor001";
pub const PERSON: &str = "act_mira0000001";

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

fn token(variable: &str) -> PropValue {
    PropValue::Token(TokenRef {
        variable_id: VariableId(variable.into()),
    })
}

fn props(entries: &[(&str, PropValue)]) -> BTreeMap<PropKey, PropValue> {
    entries
        .iter()
        .map(|(key, value)| (PropKey::new(*key), value.clone()))
        .collect()
}

struct NodeSpec<'a> {
    id: &'a str,
    artboard: &'a str,
    parent: Option<&'a str>,
    order: &'a str,
    kind: NodeKind,
    name: &'a str,
    props: BTreeMap<PropKey, PropValue>,
    instance: Option<InstanceData>,
}

fn node(spec: NodeSpec<'_>) -> Node {
    Node {
        id: NodeId(spec.id.into()),
        artboard_id: ArtboardId(spec.artboard.into()),
        parent_id: spec.parent.map(|parent| NodeId(parent.into())),
        order: spec.order.into(),
        kind: spec.kind,
        name: spec.name.into(),
        visible: true,
        locked: false,
        props: spec.props,
        instance: spec.instance,
        slot: None,
        last_edited_by: None,
        last_edited_revision: 1,
        interactions: Vec::new(),
    }
}

fn instance(component: &str, variants: &[(&str, &str)], values: &[(&str, &str)]) -> InstanceData {
    InstanceData {
        component_id: ComponentId(component.into()),
        variants: variants
            .iter()
            .map(|(axis, option)| ((*axis).to_owned(), (*option).to_owned()))
            .collect(),
        props: values
            .iter()
            .map(|(name, value)| ((*name).to_owned(), ScalarValue::String((*value).to_owned())))
            .collect(),
    }
}

fn color_values(light: VariableValue, dark: VariableValue) -> BTreeMap<ModeId, VariableValue> {
    BTreeMap::from([
        (ModeId(MODE_LIGHT.into()), light),
        (ModeId(MODE_DARK.into()), dark),
    ])
}

fn color(value: &str) -> VariableValue {
    VariableValue::Color(ColorValue {
        value: value.into(),
    })
}

fn alias(variable: &str) -> VariableValue {
    VariableValue::Alias(TokenRef {
        variable_id: VariableId(variable.into()),
    })
}

fn variable(
    id: &str,
    name: &str,
    value_type: VariableType,
    tier: VariableTier,
    values: BTreeMap<ModeId, VariableValue>,
) -> Variable {
    Variable {
        id: VariableId(id.into()),
        collection_id: CollectionId(COLLECTION_THEME.into()),
        name: name.into(),
        value_type,
        tier,
        values,
        css_name: format!("--{}", name.replace('/', "-")),
        description: String::new(),
        revision: 1,
    }
}

fn component(
    id: &str,
    name: &str,
    description: &str,
    variants: Vec<VariantAxis>,
    properties: Vec<ComponentProperty>,
    tsx: &str,
) -> ComponentDefinition {
    ComponentDefinition {
        id: ComponentId(id.into()),
        name: name.into(),
        description: description.into(),
        source: ComponentSource {
            registry_item: Some(format!("@shadcn/{}", name.to_ascii_lowercase())),
            foundation: Some("base-ui".into()),
            pinned_version: None,
            local_revision: 1,
        },
        properties,
        variants,
        slots: vec![SlotDefinition {
            name: "children".into(),
            required: false,
            allowed_components: Vec::new(),
        }],
        states: vec!["hover".into(), "focus".into(), "disabled".into()],
        base_classes: String::new(),
        tsx: tsx.into(),
        override_rules: OverrideRules {
            allowed: vec![PropKey::new("width"), PropKey::new("widthMode")],
            reserved: vec![PropKey::new("fill"), PropKey::new("radius")],
        },
        specimen_artboard_id: None,
        protected: false,
        revision: 1,
    }
}

fn axis(name: &str, options: &[(&str, &str)]) -> VariantAxis {
    VariantAxis {
        name: name.into(),
        options: options
            .iter()
            .map(|(option, classes)| VariantOption {
                name: (*option).into(),
                classes: (*classes).into(),
            })
            .collect(),
        default_option: options[0].0.into(),
    }
}

fn library() -> Library {
    let collections = vec![VariableCollection {
        id: CollectionId(COLLECTION_THEME.into()),
        name: "Theme".into(),
        modes: vec![
            Mode {
                id: ModeId(MODE_LIGHT.into()),
                name: "Light".into(),
            },
            Mode {
                id: ModeId(MODE_DARK.into()),
                name: "Dark".into(),
            },
        ],
        default_mode_id: ModeId(MODE_LIGHT.into()),
        order: "a".into(),
    }];
    let variables = vec![
        variable(
            VAR_BLUE_500,
            "blue/500",
            VariableType::Color,
            VariableTier::Primitive,
            color_values(color("#3b82f6"), color("#3b82f6")),
        ),
        variable(
            VAR_BLUE_300,
            "blue/300",
            VariableType::Color,
            VariableTier::Primitive,
            color_values(color("#93c5fd"), color("#93c5fd")),
        ),
        variable(
            VAR_PRIMARY,
            "primary",
            VariableType::Color,
            VariableTier::Semantic,
            color_values(alias(VAR_BLUE_500), alias(VAR_BLUE_300)),
        ),
        variable(
            VAR_FOREGROUND,
            "foreground",
            VariableType::Color,
            VariableTier::Semantic,
            color_values(color("#0a0a0a"), color("#fafafa")),
        ),
        variable(
            VAR_BACKGROUND,
            "background",
            VariableType::Color,
            VariableTier::Semantic,
            color_values(color("#ffffff"), color("#0a0a0a")),
        ),
        variable(
            VAR_RADIUS,
            "radius",
            VariableType::Dimension,
            VariableTier::Semantic,
            color_values(
                VariableValue::Dimension(NumberValue {
                    value: 8.0,
                    unit: Unit::Px,
                }),
                VariableValue::Dimension(NumberValue {
                    value: 8.0,
                    unit: Unit::Px,
                }),
            ),
        ),
    ];
    let label = ComponentProperty {
        name: "label".into(),
        prop_type: ComponentPropType::String,
        default_value: Some(ScalarValue::String("Button".into())),
        required: false,
        options: Vec::new(),
        description: "The button text.".into(),
    };
    let components = vec![
        component(
            COMPONENT_BUTTON,
            "Button",
            "An action people can take.",
            vec![
                axis(
                    "variant",
                    &[
                        ("default", "bg-primary text-primary-foreground"),
                        ("secondary", "bg-secondary text-secondary-foreground"),
                        ("ghost", "hover:bg-accent"),
                    ],
                ),
                axis(
                    "size",
                    &[
                        ("default", "h-9 px-4"),
                        ("sm", "h-8 px-3"),
                        ("lg", "h-10 px-6"),
                    ],
                ),
            ],
            vec![label],
            "<button className=\"inline-flex items-center rounded-md\">{label}</button>",
        ),
        component(
            COMPONENT_CARD,
            "Card",
            "A surface that groups related content.",
            Vec::new(),
            Vec::new(),
            "<div className=\"rounded-xl border bg-card p-6\">{children}</div>",
        ),
        component(
            COMPONENT_AVATAR,
            "Avatar",
            "A person's picture or initials.",
            vec![axis("size", &[("default", "size-8"), ("lg", "size-12")])],
            Vec::new(),
            "<span className=\"rounded-full\" />",
        ),
    ];
    Library {
        revision: 2,
        collections,
        variables,
        components,
        assets: Vec::new(),
    }
}

fn profile_nodes() -> Vec<Node> {
    let ab = ARTBOARD_PROFILE;
    vec![
        node(NodeSpec {
            id: NODE_ROOT,
            artboard: ab,
            parent: None,
            order: "i",
            kind: NodeKind::Frame,
            name: "Profile",
            props: props(&[
                ("tag", string("main")),
                ("layout", string("flex")),
                ("direction", string("column")),
                ("gap", number(16.0)),
                ("fill", token(VAR_BACKGROUND)),
            ]),
            instance: None,
        }),
        node(NodeSpec {
            id: NODE_AVATAR,
            artboard: ab,
            parent: Some(NODE_ROOT),
            order: "i",
            kind: NodeKind::Instance,
            name: "Avatar",
            props: BTreeMap::new(),
            instance: Some(instance(COMPONENT_AVATAR, &[("size", "lg")], &[])),
        }),
        node(NodeSpec {
            id: NODE_NAME,
            artboard: ab,
            parent: Some(NODE_ROOT),
            order: "r",
            kind: NodeKind::Text,
            name: "Name",
            props: props(&[
                ("tag", string("h1")),
                ("content", string("Ada Lovelace")),
                (
                    "color",
                    PropValue::Color(ColorValue {
                        value: "#1a1a1a".into(),
                    }),
                ),
            ]),
            instance: None,
        }),
        node(NodeSpec {
            id: NODE_CARD,
            artboard: ab,
            parent: Some(NODE_ROOT),
            order: "v",
            kind: NodeKind::Instance,
            name: "Plan",
            props: BTreeMap::new(),
            instance: Some(instance(COMPONENT_CARD, &[], &[])),
        }),
        node(NodeSpec {
            id: NODE_CARD_TITLE,
            artboard: ab,
            parent: Some(NODE_CARD),
            order: "i",
            kind: NodeKind::Text,
            name: "Plan title",
            props: props(&[("tag", string("h2")), ("content", string("Current plan"))]),
            instance: None,
        }),
        node(NodeSpec {
            id: NODE_CARD_BODY,
            artboard: ab,
            parent: Some(NODE_CARD),
            order: "r",
            kind: NodeKind::Frame,
            name: "Plan details",
            props: props(&[("tag", string("div"))]),
            instance: None,
        }),
        node(NodeSpec {
            id: NODE_CARD_NOTE,
            artboard: ab,
            parent: Some(NODE_CARD_BODY),
            order: "i",
            kind: NodeKind::Text,
            name: "Renewal note",
            props: props(&[
                ("tag", string("p")),
                ("content", string("Renews on 1 January")),
            ]),
            instance: None,
        }),
        node(NodeSpec {
            id: NODE_UPGRADE,
            artboard: ab,
            parent: Some(NODE_CARD),
            order: "v",
            kind: NodeKind::Instance,
            name: "Upgrade",
            props: BTreeMap::new(),
            instance: Some(instance(
                COMPONENT_BUTTON,
                &[("variant", "default"), ("size", "lg")],
                &[("label", "Upgrade plan")],
            )),
        }),
        node(NodeSpec {
            id: NODE_FOOTER,
            artboard: ab,
            parent: None,
            order: "r",
            kind: NodeKind::Frame,
            name: "Footer",
            props: props(&[("tag", string("footer"))]),
            instance: None,
        }),
        node(NodeSpec {
            id: NODE_SIGN_OUT,
            artboard: ab,
            parent: Some(NODE_FOOTER),
            order: "i",
            kind: NodeKind::Instance,
            name: "Sign out",
            props: BTreeMap::new(),
            instance: Some(instance(
                COMPONENT_BUTTON,
                &[("variant", "ghost")],
                &[("label", "Sign out")],
            )),
        }),
    ]
}

fn settings_nodes() -> Vec<Node> {
    let ab = ARTBOARD_SETTINGS;
    vec![
        node(NodeSpec {
            id: NODE_SETTINGS_ROOT,
            artboard: ab,
            parent: None,
            order: "i",
            kind: NodeKind::Frame,
            name: "Settings",
            props: props(&[("tag", string("main"))]),
            instance: None,
        }),
        node(NodeSpec {
            id: NODE_SETTINGS_SAVE,
            artboard: ab,
            parent: Some(NODE_SETTINGS_ROOT),
            order: "i",
            kind: NodeKind::Instance,
            name: "Save",
            props: BTreeMap::new(),
            instance: Some(instance(COMPONENT_BUTTON, &[], &[("label", "Save")])),
        }),
    ]
}

fn artboard(id: &str, name: &str, order: &str, x: f64, revision: u64) -> Artboard {
    Artboard {
        id: ArtboardId(id.into()),
        page_id: PageId(PAGE_SCREENS.into()),
        name: name.into(),
        order: order.into(),
        x,
        y: 0.0,
        width: 390.0,
        height: 844.0,
        revision,
        modes: BTreeMap::new(),
        locked: false,
        last_edited_by: None,
        flow: None,
    }
}

/// The person whose selection the stand-in shares.
pub fn person() -> Actor {
    Actor {
        id: ActorId(PERSON.into()),
        kind: ActorKind::Person,
        display_name: "Mira Chen".into(),
        color: "#0090ff".into(),
        agent: None,
    }
}

/// The seeded Atom project.
pub fn atom() -> ProjectState {
    let created_at = now_rfc3339();
    let project_id = ProjectId(PROJECT.into());
    let raw_color_fix = SuggestedFix {
        description: "Bind the text color to the foreground token.".into(),
        ops: vec![Op::PatchNode(PatchNode {
            node_id: NodeId(NODE_NAME.into()),
            name: None,
            visible: None,
            locked: None,
            set: props(&[("color", token(VAR_FOREGROUND))]),
            unset: Vec::new(),
            interactions: None,
        })],
    };
    ProjectState {
        project: Project {
            id: project_id.clone(),
            name: "Atom".into(),
            format_version: delight_protocol::FORMAT_VERSION,
            generation: 0,
            document_revision: 4,
            library_revision: 2,
            created_at: created_at.clone(),
            updated_at: created_at.clone(),
        },
        file_name: "atom.delight".into(),
        open: true,
        pages: vec![
            Page {
                id: PageId(PAGE_SCREENS.into()),
                name: "Screens".into(),
                order: "i".into(),
            },
            Page {
                id: PageId(PAGE_BILLING.into()),
                name: "Billing".into(),
                order: "r".into(),
            },
        ],
        artboards: vec![
            artboard(ARTBOARD_PROFILE, "Profile", "i", 0.0, 3),
            artboard(ARTBOARD_SETTINGS, "Settings", "r", 480.0, 1),
        ],
        nodes: profile_nodes()
            .into_iter()
            .chain(settings_nodes())
            .collect(),
        library: library(),
        policy: Policy {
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
        },
        exceptions: Vec::new(),
        issues: vec![Issue {
            id: IssueId(ISSUE_RAW_COLOR.into()),
            project_id,
            source: IssueSource::Delight,
            rule: "no-raw-colors".into(),
            severity: Severity::Warning,
            status: IssueStatus::Open,
            message: "The name uses a raw color instead of a token.".into(),
            page_id: Some(PageId(PAGE_SCREENS.into())),
            artboard_id: Some(ArtboardId(ARTBOARD_PROFILE.into())),
            node_id: Some(NodeId(NODE_NAME.into())),
            component_id: None,
            revision: 3,
            change_author: None,
            reported_by: ActorId(PERSON.into()),
            conditions: None,
            suggestions: vec![raw_color_fix],
            root_cause: None,
            created_at,
        }],
    }
}

/// What Mira has selected: the Upgrade button on Profile.
pub fn selections() -> Vec<SharedSelection> {
    let link = DesignLink {
        project_id: ProjectId(PROJECT.into()),
        page_id: Some(PageId(PAGE_SCREENS.into())),
        artboard_id: Some(ArtboardId(ARTBOARD_PROFILE.into())),
        node_ids: vec![NodeId(NODE_UPGRADE.into())],
        checkpoint_id: None,
    };
    vec![SharedSelection {
        actor: person(),
        page_id: link.page_id.clone(),
        artboard_id: link.artboard_id.clone(),
        node_ids: link.node_ids.clone(),
        link: link.to_path(),
    }]
}
