//! Acceptance tests for the write engine, run against the in-memory store.

use delight_engine::{
    DocumentRead, Engine, FairQueue, MemoryDocument, Notice, ProjectWriter, QueueLimits, Role, Tsx,
    TsxDraft, TsxInteraction, WriteContext, resolve_variable,
};
use delight_protocol::sync::Change;
use delight_protocol::{
    Actor, ActorId, ActorKind, AgentInfo, AgentSessionId, Artboard, ArtboardId, CheckStatus,
    ClientInfo, ClientKind, CollectionId, ColorValue, ComponentDefinition, ComponentId,
    ComponentPropType, ComponentProperty, ComponentSource, CreateArtboard, CreateVariable,
    DeleteNodes, DeleteVariable, DuplicateNodes, Enforcement, ErrorCode, ExceptionScope,
    Expectations, InsertNodes, InsertTsx, InstanceData, Mode, ModeId, MoveNodes, NewNode, Node,
    NodeId, NodeKind, NumberValue, Op, OperationId, OverrideRules, Page, PageId, Parent, PatchNode,
    Policy, Position, ProjectId, PropKey, PropValue, ProtocolError, RecordException,
    RemoveException, ReplaceTsx, RuleConfig, RuleLevel, ScalarValue, SetInstance, SetPolicy,
    Shadow, ShadowsValue, StringValue, TokenRef, Unit, UnwrapNode, UpdateComponent, UpdateVariable,
    Variable, VariableCollection, VariableId, VariableTier, VariableType, VariableValue,
    VariantAxis, VariantOption, WrapNodes, WriteRequest,
};
use std::collections::BTreeMap;

// ---- Fixture ----

struct Fixture {
    project: ProjectId,
    page: PageId,
    desktop: ArtboardId,
    mobile: ArtboardId,
    desktop_root: NodeId,
    mobile_root: NodeId,
    theme: CollectionId,
    light: ModeId,
    dark: ModeId,
    radius: VariableId,
    primary: VariableId,
    button: ComponentId,
}

impl Fixture {
    fn new() -> Self {
        Self {
            project: ProjectId::generate(),
            page: PageId::generate(),
            desktop: ArtboardId::generate(),
            mobile: ArtboardId::generate(),
            desktop_root: NodeId::generate(),
            mobile_root: NodeId::generate(),
            theme: CollectionId::generate(),
            light: ModeId::generate(),
            dark: ModeId::generate(),
            radius: VariableId::generate(),
            primary: VariableId::generate(),
            button: ComponentId::generate(),
        }
    }

    fn document(&self) -> MemoryDocument {
        let mut doc = MemoryDocument::new(self.project.clone(), "Billing");
        doc.seed_revisions(0, 1, 1);
        doc.seed_page(Page {
            id: self.page.clone(),
            name: "Settings".into(),
            order: "a0".into(),
        });
        for (id, name, order, root) in [
            (
                &self.desktop,
                "Billing settings / Desktop",
                "a0",
                &self.desktop_root,
            ),
            (
                &self.mobile,
                "Billing settings / Mobile",
                "a1",
                &self.mobile_root,
            ),
        ] {
            doc.seed_artboard(Artboard {
                id: id.clone(),
                page_id: self.page.clone(),
                name: name.into(),
                order: order.into(),
                x: 0.0,
                y: 0.0,
                width: 1440.0,
                height: 900.0,
                revision: 1,
                modes: BTreeMap::new(),
                locked: false,
                last_edited_by: None,
                flow: None,
            });
            doc.seed_node(frame(root, id, "Page"));
        }
        doc.seed_collection(VariableCollection {
            id: self.theme.clone(),
            name: "Theme".into(),
            modes: vec![
                Mode {
                    id: self.light.clone(),
                    name: "Light".into(),
                },
                Mode {
                    id: self.dark.clone(),
                    name: "Dark".into(),
                },
            ],
            default_mode_id: self.light.clone(),
            order: "a0".into(),
        });
        let rem = |value| {
            VariableValue::Dimension(NumberValue {
                value,
                unit: Unit::Rem,
            })
        };
        doc.seed_variable(Variable {
            id: self.radius.clone(),
            collection_id: self.theme.clone(),
            name: "radius".into(),
            value_type: VariableType::Dimension,
            tier: VariableTier::Semantic,
            values: BTreeMap::from([
                (self.light.clone(), rem(0.5)),
                (self.dark.clone(), rem(0.5)),
            ]),
            css_name: "--radius".into(),
            description: String::new(),
            revision: 1,
        });
        let color = |value: &str| {
            VariableValue::Color(ColorValue {
                value: value.into(),
            })
        };
        doc.seed_variable(Variable {
            id: self.primary.clone(),
            collection_id: self.theme.clone(),
            name: "action.primary".into(),
            value_type: VariableType::Color,
            tier: VariableTier::Semantic,
            values: BTreeMap::from([
                (self.light.clone(), color("#2563eb")),
                (self.dark.clone(), color("#60a5fa")),
            ]),
            css_name: "--action-primary".into(),
            description: String::new(),
            revision: 1,
        });
        doc.seed_component(self.button_definition(true));
        doc
    }

    fn button_definition(&self, with_secondary: bool) -> ComponentDefinition {
        let mut options = vec![VariantOption {
            name: "primary".into(),
            classes: "bg-(--action-primary) text-white".into(),
        }];
        if with_secondary {
            options.push(VariantOption {
                name: "secondary".into(),
                classes: "bg-secondary".into(),
            });
        }
        ComponentDefinition {
            id: self.button.clone(),
            name: "Button".into(),
            description: "A button.".into(),
            source: ComponentSource {
                registry_item: Some("@shadcn/button".into()),
                foundation: Some("base-ui".into()),
                pinned_version: None,
                local_revision: 0,
            },
            properties: vec![ComponentProperty {
                name: "label".into(),
                prop_type: ComponentPropType::String,
                default_value: Some(ScalarValue::String("Button".into())),
                required: true,
                options: Vec::new(),
                description: String::new(),
            }],
            variants: vec![VariantAxis {
                name: "variant".into(),
                options,
                default_option: "primary".into(),
            }],
            slots: Vec::new(),
            states: Vec::new(),
            base_classes: "inline-flex rounded-[var(--radius)] px-4".into(),
            tsx: "export function Button(props) { return <button {...props} /> }".into(),
            override_rules: OverrideRules {
                allowed: vec![
                    PropKey::new("width"),
                    PropKey::new("widthMode"),
                    PropKey::new("md:widthMode"),
                ],
                reserved: vec![
                    PropKey::new("fill"),
                    PropKey::new("color"),
                    PropKey::new("radius"),
                ],
            },
            specimen_artboard_id: None,
            protected: false,
            revision: 1,
        }
    }

    fn writer(&self) -> ProjectWriter<MemoryDocument> {
        ProjectWriter::new(self.document(), Engine::new().with_tsx(StubTsx::new(self)))
    }

    fn request(&self, expect: Expectations, ops: Vec<Op>) -> WriteRequest {
        WriteRequest {
            project_id: self.project.clone(),
            operation_id: OperationId::generate(),
            expect,
            ops,
            dry_run: false,
            label: None,
        }
    }

    fn button_instance(&self, name: &str, label: &str) -> NewNode {
        NewNode {
            id: None,
            parent_id: None,
            kind: NodeKind::Instance,
            name: name.into(),
            props: BTreeMap::new(),
            instance: Some(InstanceData {
                component_id: self.button.clone(),
                variants: BTreeMap::new(),
                props: BTreeMap::from([("label".to_owned(), ScalarValue::String(label.into()))]),
            }),
            slot: None,
            interactions: Vec::new(),
        }
    }

    fn insert_into(&self, artboard: &ArtboardId, root: &NodeId, nodes: Vec<NewNode>) -> Op {
        Op::InsertNodes(InsertNodes {
            parent: Parent {
                artboard_id: artboard.clone(),
                node_id: Some(root.clone()),
            },
            position: Position::End,
            nodes,
        })
    }
}

fn frame(id: &NodeId, artboard: &ArtboardId, name: &str) -> Node {
    Node {
        id: id.clone(),
        artboard_id: artboard.clone(),
        parent_id: None,
        order: "a0".into(),
        kind: NodeKind::Frame,
        name: name.into(),
        visible: true,
        locked: false,
        props: BTreeMap::new(),
        instance: None,
        slot: None,
        last_edited_by: None,
        last_edited_revision: 1,
        interactions: Vec::new(),
    }
}

fn text(name: &str, content: &str) -> NewNode {
    NewNode {
        id: None,
        parent_id: None,
        kind: NodeKind::Text,
        name: name.into(),
        props: BTreeMap::from([(
            PropKey::new("content"),
            PropValue::String(StringValue {
                value: content.into(),
            }),
        )]),
        instance: None,
        slot: None,
        interactions: Vec::new(),
    }
}

fn with_id(mut node: NewNode, id: &NodeId) -> NewNode {
    node.id = Some(id.clone());
    node
}

fn on(artboards: &[(&ArtboardId, u64)]) -> Expectations {
    Expectations {
        generation: 0,
        artboards: artboards
            .iter()
            .map(|(id, revision)| ((*id).clone(), *revision))
            .collect(),
        library: None,
        document: None,
    }
}

fn library(revision: u64) -> Expectations {
    Expectations {
        library: Some(revision),
        ..on(&[])
    }
}

fn document(revision: u64) -> Expectations {
    Expectations {
        document: Some(revision),
        ..on(&[])
    }
}

fn agent(name: &str, client: ClientKind, model: &str, effort: &str) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Agent,
        display_name: name.into(),
        color: "#f59e0b".into(),
        agent: Some(AgentInfo {
            session_id: AgentSessionId::generate(),
            client: ClientInfo {
                name: client.label().to_lowercase(),
                version: "1.0.0".into(),
            },
            client_kind: client,
            model: model.into(),
            reasoning_effort: effort.into(),
        }),
    }
}

fn amber() -> WriteContext {
    WriteContext::new(
        agent("Amber Falcon", ClientKind::Codex, "gpt-6.3-astra", "high"),
        Role::Editor,
    )
}

fn cobalt() -> WriteContext {
    WriteContext::new(
        agent(
            "Cobalt Heron",
            ClientKind::ClaudeCode,
            "claude-sonnet-4-5",
            "medium",
        ),
        Role::Editor,
    )
}

fn maya(role: Role) -> WriteContext {
    WriteContext::new(
        Actor {
            id: ActorId::generate(),
            kind: ActorKind::Person,
            display_name: "Maya".into(),
            color: "#6366f1".into(),
            agent: None,
        },
        role,
    )
}

fn revision(writer: &ProjectWriter<MemoryDocument>, artboard: &ArtboardId) -> u64 {
    writer.read(|doc| doc.artboard(artboard).unwrap().revision)
}

fn fails(result: Result<impl std::fmt::Debug, ProtocolError>) -> ProtocolError {
    match result {
        Ok(value) => panic!("expected an error, got {value:?}"),
        Err(error) => error,
    }
}

/// Compiles a few fixed snippets, standing in for the TSX compiler.
struct StubTsx {
    button: ComponentId,
}

impl StubTsx {
    fn new(fixture: &Fixture) -> Self {
        Self {
            button: fixture.button.clone(),
        }
    }
}

impl Tsx for StubTsx {
    fn compile(
        &self,
        source: &str,
        view: &dyn DocumentRead,
    ) -> Result<Vec<TsxDraft>, ProtocolError> {
        if source == r#"<Button data-name="Pay">Pay now</Button>"# {
            return Ok(vec![TsxDraft {
                id: None,
                kind: NodeKind::Instance,
                name: "Pay".into(),
                props: BTreeMap::new(),
                instance: Some(InstanceData {
                    component_id: self.button.clone(),
                    variants: BTreeMap::new(),
                    props: BTreeMap::from([(
                        "label".to_owned(),
                        ScalarValue::String("Pay now".into()),
                    )]),
                }),
                slot: None,
                children: Vec::new(),
                interactions: Vec::new(),
            }]);
        }
        // `link:<name>` is a button that goes to the screen with that name.
        if let Some(name) = source.strip_prefix("link:") {
            return Ok(vec![TsxDraft {
                id: None,
                kind: NodeKind::Instance,
                name: "Next".into(),
                props: BTreeMap::new(),
                instance: Some(InstanceData {
                    component_id: self.button.clone(),
                    variants: BTreeMap::new(),
                    props: BTreeMap::new(),
                }),
                slot: None,
                children: Vec::new(),
                interactions: vec![TsxInteraction {
                    interaction: delight_protocol::Interaction {
                        trigger: delight_protocol::Trigger::Click,
                        action: delight_protocol::Action::Navigate(delight_protocol::Navigate {
                            artboard_id: ArtboardId("ab_unresolved".into()),
                            transition: None,
                        }),
                        intent: None,
                    },
                    screen_name: Some(name.to_owned()),
                    line: 2,
                    column: 3,
                }],
            }]);
        }
        // `same:<id>` prints a node back exactly as it is stored.
        if let Some(id) = source.strip_prefix("same:") {
            let id = NodeId(id.to_owned());
            let draft = draft_of(view, &id).expect("stub knows the node");
            return Ok(vec![draft]);
        }
        Err(ProtocolError::new(
            ErrorCode::InvalidTsx,
            "The stub cannot read this.",
        ))
    }
}

fn draft_of(view: &dyn DocumentRead, id: &NodeId) -> Option<TsxDraft> {
    let node = view.node(id)?;
    let children = delight_engine::sorted_children(view, &node.artboard_id, Some(&node.id))
        .iter()
        .filter_map(|child| draft_of(view, &child.id))
        .collect();
    Some(TsxDraft {
        id: Some(node.id),
        kind: node.kind,
        name: node.name,
        props: node.props,
        instance: node.instance,
        slot: node.slot,
        children,
        interactions: node
            .interactions
            .into_iter()
            .map(|interaction| TsxInteraction {
                interaction,
                screen_name: None,
                line: 0,
                column: 0,
            })
            .collect(),
    })
}

// ---- Concurrency and retries ----

#[test]
fn two_agents_on_different_artboards_both_commit() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let a = fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![fx.insert_into(
            &fx.desktop,
            &fx.desktop_root,
            vec![text("Title", "Billing")],
        )],
    );
    let b = fx.request(
        on(&[(&fx.mobile, 1)]),
        vec![fx.insert_into(&fx.mobile, &fx.mobile_root, vec![text("Title", "Billing")])],
    );
    // Both plan against the same state before either commits.
    let prepared_a = writer.prepare(&amber(), &a).unwrap();
    let prepared_b = writer.prepare(&cobalt(), &b).unwrap();
    let result_a = writer.commit(prepared_a).unwrap().result;
    let result_b = writer.commit(prepared_b).unwrap().result;
    assert_eq!(result_a.artboards.get(&fx.desktop), Some(&2));
    assert_eq!(result_b.artboards.get(&fx.mobile), Some(&2));
    assert_eq!(revision(&writer, &fx.desktop), 2);
    assert_eq!(revision(&writer, &fx.mobile), 2);
    // Node edits leave the document revision alone.
    assert_eq!(writer.read(|doc| doc.project().document_revision), 1);
    assert_eq!(writer.read(MemoryDocument::node_count), 4);
}

#[test]
fn a_stale_batch_on_the_same_artboard_fails_and_changes_nothing() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let first = fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![fx.insert_into(
            &fx.desktop,
            &fx.desktop_root,
            vec![text("Title", "Billing")],
        )],
    );
    let second = fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![fx.insert_into(
            &fx.desktop,
            &fx.desktop_root,
            vec![text("Subtitle", "Plans")],
        )],
    );
    // The second batch was planned before the first committed: the writer
    // replans it under the lock and finds it stale.
    let prepared_second = writer.prepare(&cobalt(), &second).unwrap();
    writer.write(&amber(), &first).unwrap();
    let error = fails(writer.commit(prepared_second));
    assert_eq!(error.code, ErrorCode::StaleRevision);
    assert_eq!(
        error.message,
        "Billing settings / Desktop is at revision 2, but the batch expected 1."
    );
    assert_eq!(
        error.details.next_action.as_deref(),
        Some("Read the artboard again and retry the batch against revision 2.")
    );
    assert_eq!(
        error.details.path,
        Some(format!("expect.artboards.{}", fx.desktop))
    );
    assert_eq!(error.details.op_index, Some(0));
    let current = error.details.current.as_ref().unwrap();
    assert_eq!(current.artboards.get(&fx.desktop), Some(&2));
    let snippet = error.details.snippet.as_deref().unwrap();
    assert!(snippet.contains(fx.desktop_root.as_str()), "{snippet}");
    assert!(snippet.contains("Title"), "{snippet}");
    assert_eq!(writer.read(MemoryDocument::node_count), 3);

    // Sent fresh, it fails the same way.
    let error = fails(writer.write(&cobalt(), &second));
    assert_eq!(error.code, ErrorCode::StaleRevision);
    assert_eq!(revision(&writer, &fx.desktop), 2);
}

#[test]
fn a_retried_insert_returns_the_stored_result_before_revision_checks() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let request = fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![fx.insert_into(
            &fx.desktop,
            &fx.desktop_root,
            vec![text("Title", "Billing")],
        )],
    );
    let first = writer.write(&amber(), &request).unwrap();
    assert!(!first.result.replayed);
    // Another write moves the artboard on before the retry arrives.
    writer
        .write(
            &cobalt(),
            &fx.request(
                on(&[(&fx.desktop, 2)]),
                vec![fx.insert_into(&fx.desktop, &fx.desktop_root, vec![text("Note", "Hi")])],
            ),
        )
        .unwrap();
    let retry = writer.write(&amber(), &request).unwrap();
    assert!(retry.result.replayed);
    assert!(retry.commit.is_none());
    assert_eq!(retry.result.created, first.result.created);
    assert_eq!(retry.result.artboards, first.result.artboards);
    // One title, not two.
    assert_eq!(writer.read(MemoryDocument::node_count), 4);
    assert_eq!(revision(&writer, &fx.desktop), 3);
}

#[test]
fn a_reused_operation_id_with_different_content_fails() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let request = fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![fx.insert_into(
            &fx.desktop,
            &fx.desktop_root,
            vec![text("Title", "Billing")],
        )],
    );
    writer.write(&amber(), &request).unwrap();
    let mut changed = request.clone();
    changed.expect = on(&[(&fx.desktop, 2)]);
    changed.ops = vec![fx.insert_into(&fx.desktop, &fx.desktop_root, vec![text("Other", "x")])];
    let error = fails(writer.write(&amber(), &changed));
    assert_eq!(error.code, ErrorCode::OperationIdReused);
    assert_eq!(writer.read(MemoryDocument::node_count), 3);
}

#[test]
fn a_restored_checkpoint_makes_old_batches_stale() {
    let fx = Fixture::new();
    let writer = fx.writer();
    writer.with_store_mut(MemoryDocument::advance_generation);
    let error = fails(writer.write(
        &amber(),
        &fx.request(
            on(&[(&fx.desktop, 1)]),
            vec![fx.insert_into(&fx.desktop, &fx.desktop_root, vec![text("Title", "x")])],
        ),
    ));
    assert_eq!(error.code, ErrorCode::StaleGeneration);
    assert_eq!(error.details.current.as_ref().unwrap().generation, 1);
}

#[test]
fn a_new_artboard_can_be_created_filled_and_edited_in_one_batch() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let artboard = ArtboardId::generate();
    let card = NodeId::generate();
    let heading = NodeId::generate();
    let mut card_node = text("Card", "");
    card_node.kind = NodeKind::Frame;
    card_node.props.clear();
    card_node.id = Some(card.clone());
    let mut heading_node = with_id(text("Heading", "Recovered"), &heading);
    heading_node.parent_id = Some(card.clone());
    let request = fx.request(
        document(1),
        vec![
            Op::CreateArtboard(CreateArtboard {
                id: Some(artboard.clone()),
                page_id: fx.page.clone(),
                name: "Recovered / Desktop".into(),
                x: 2000.0,
                y: 0.0,
                width: 1440.0,
                height: 900.0,
                modes: BTreeMap::new(),
            }),
            Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: artboard.clone(),
                    node_id: None,
                },
                position: Position::End,
                nodes: vec![card_node, heading_node],
            }),
            Op::PatchNode(PatchNode {
                node_id: heading.clone(),
                name: Some("Title".into()),
                visible: None,
                locked: None,
                set: BTreeMap::from([(
                    PropKey::new("content"),
                    PropValue::String(StringValue {
                        value: "Recovered plan".into(),
                    }),
                )]),
                unset: Vec::new(),
                interactions: None,
            }),
        ],
    );
    let outcome = writer.write(&amber(), &request).unwrap();
    assert_eq!(outcome.result.artboards.get(&artboard), Some(&1));
    assert_eq!(outcome.result.document_revision, 2);
    let stored = writer.read(|doc| doc.node(&heading)).unwrap();
    assert_eq!(stored.name, "Title");
    assert_eq!(stored.parent_id.as_ref(), Some(&card));
    assert_eq!(stored.last_edited_revision, 1);
    assert!(outcome.result.link.contains(artboard.as_str()));
}

// ---- Attribution ----

#[test]
fn every_changed_node_and_artboard_names_its_last_editor() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let ctx = amber();
    let outcome = writer
        .write(
            &ctx,
            &fx.request(
                on(&[(&fx.desktop, 1)]),
                vec![
                    fx.insert_into(
                        &fx.desktop,
                        &fx.desktop_root,
                        vec![text("Title", "Billing")],
                    ),
                    Op::PatchNode(PatchNode {
                        node_id: fx.desktop_root.clone(),
                        name: Some("Billing page".into()),
                        visible: None,
                        locked: None,
                        set: BTreeMap::new(),
                        unset: Vec::new(),
                        interactions: None,
                    }),
                ],
            ),
        )
        .unwrap();
    let commit = outcome.commit.unwrap();
    let mut nodes = 0;
    for change in &commit.changes {
        match change {
            Change::NodeUpserted(changed) => {
                nodes += 1;
                assert_eq!(changed.node.last_edited_by.as_ref(), Some(&ctx.actor.id));
                assert_eq!(changed.node.last_edited_revision, 2);
            }
            Change::ArtboardUpserted(changed) => {
                assert_eq!(
                    changed.artboard.last_edited_by.as_ref(),
                    Some(&ctx.actor.id)
                );
                assert_eq!(changed.artboard.revision, 2);
            }
            _ => {}
        }
    }
    assert_eq!(nodes, 2);
    assert_eq!(commit.actor_id, ctx.actor.id);
    let root = writer.read(|doc| doc.node(&fx.desktop_root)).unwrap();
    assert_eq!(root.last_edited_by.as_ref(), Some(&ctx.actor.id));
    let artboard = writer.read(|doc| doc.artboard(&fx.desktop)).unwrap();
    assert_eq!(artboard.last_edited_by.as_ref(), Some(&ctx.actor.id));
    // The untouched artboard keeps its history.
    let mobile = writer.read(|doc| doc.artboard(&fx.mobile)).unwrap();
    assert_eq!(mobile.last_edited_by, None);
}

// ---- Components and tokens ----

#[test]
fn manual_and_tsx_buttons_share_one_definition() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let manual = writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 1)]),
                vec![fx.insert_into(
                    &fx.desktop,
                    &fx.desktop_root,
                    vec![fx.button_instance("Save", "Save")],
                )],
            ),
        )
        .unwrap();
    let via_tsx = writer
        .write(
            &cobalt(),
            &fx.request(
                on(&[(&fx.mobile, 1)]),
                vec![Op::InsertTsx(InsertTsx {
                    parent: Parent {
                        artboard_id: fx.mobile.clone(),
                        node_id: Some(fx.mobile_root.clone()),
                    },
                    position: Position::End,
                    tsx: r#"<Button data-name="Pay">Pay now</Button>"#.into(),
                })],
            ),
        )
        .unwrap();
    let id_of =
        |outcome: &delight_engine::WriteOutcome| NodeId(outcome.result.created[0].id.clone());
    let save = writer.read(|doc| doc.node(&id_of(&manual))).unwrap();
    let pay = writer.read(|doc| doc.node(&id_of(&via_tsx))).unwrap();
    assert_eq!(save.instance.as_ref().unwrap().component_id, fx.button);
    assert_eq!(pay.instance.as_ref().unwrap().component_id, fx.button);
    assert_eq!(
        writer.read(|doc| doc.component_instances(&fx.button)).len(),
        2
    );

    // A change to the shared radius reaches both, as a dry run shows.
    let mut dry = fx.request(
        library(1),
        vec![Op::UpdateVariable(UpdateVariable {
            variable_id: fx.radius.clone(),
            name: None,
            css_name: None,
            description: None,
            values: BTreeMap::from([(
                fx.light.clone(),
                VariableValue::Dimension(NumberValue {
                    value: 0.75,
                    unit: Unit::Rem,
                }),
            )]),
        })],
    );
    dry.dry_run = true;
    let report = writer.write(&maya(Role::Editor), &dry).unwrap();
    assert!(report.commit.is_none());
    let report = report.result.dry_run.unwrap();
    assert_eq!(report.affected_definitions, vec![fx.button.clone()]);
    assert_eq!(report.affected_variables, vec![fx.radius.clone()]);
    assert_eq!(report.affected_instances, 2);
    assert!(report.affected_artboards.contains(&fx.desktop));
    assert!(report.affected_artboards.contains(&fx.mobile));
    assert_eq!(writer.read(|doc| doc.project().library_revision), 1);

    // A label change on one instance leaves its sibling alone.
    writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 2)]),
                vec![Op::SetInstance(SetInstance {
                    node_id: save.id.clone(),
                    component_id: None,
                    variants: BTreeMap::new(),
                    props: BTreeMap::from([(
                        "label".to_owned(),
                        ScalarValue::String("Save changes".into()),
                    )]),
                    reset: Vec::new(),
                    reset_all: false,
                })],
            ),
        )
        .unwrap();
    let pay_after = writer.read(|doc| doc.node(&pay.id)).unwrap();
    assert_eq!(pay_after, pay);
    assert_eq!(revision(&writer, &fx.mobile), 2);
}

#[test]
fn an_instance_cannot_override_what_its_definition_reserves() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let mut button = fx.button_instance("Save", "Save");
    button.props.insert(
        PropKey::new("fill"),
        PropValue::Color(ColorValue {
            value: "#ff0000".into(),
        }),
    );
    let error = fails(writer.write(
        &amber(),
        &fx.request(
            on(&[(&fx.desktop, 1)]),
            vec![fx.insert_into(&fx.desktop, &fx.desktop_root, vec![button])],
        ),
    ));
    assert_eq!(error.code, ErrorCode::InvalidOp);
    assert_eq!(error.details.op_index, Some(0));
    assert_eq!(writer.read(MemoryDocument::node_count), 2);
}

#[test]
fn a_dark_value_change_moves_only_dark_resolution() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let light = BTreeMap::new();
    let dark = BTreeMap::from([(fx.theme.clone(), fx.dark.clone())]);
    let before_light = writer
        .read(|doc| resolve_variable(doc, &fx.primary, &light))
        .unwrap();
    // A layer with a literal fill keeps it.
    writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 1)]),
                vec![Op::PatchNode(PatchNode {
                    node_id: fx.desktop_root.clone(),
                    name: None,
                    visible: None,
                    locked: None,
                    set: BTreeMap::from([(
                        PropKey::new("fill"),
                        PropValue::Color(ColorValue {
                            value: "oklch(1 0 0 / 10%)".into(),
                        }),
                    )]),
                    unset: Vec::new(),
                    interactions: None,
                })],
            ),
        )
        .unwrap();
    writer
        .write(
            &maya(Role::Editor),
            &fx.request(
                library(1),
                vec![Op::UpdateVariable(UpdateVariable {
                    variable_id: fx.primary.clone(),
                    name: None,
                    css_name: None,
                    description: None,
                    values: BTreeMap::from([(
                        fx.dark.clone(),
                        VariableValue::Color(ColorValue {
                            value: "#93c5fd".into(),
                        }),
                    )]),
                })],
            ),
        )
        .unwrap();
    let after_light = writer
        .read(|doc| resolve_variable(doc, &fx.primary, &light))
        .unwrap();
    let after_dark = writer
        .read(|doc| resolve_variable(doc, &fx.primary, &dark))
        .unwrap();
    assert_eq!(after_light, before_light);
    assert_eq!(
        after_dark,
        VariableValue::Color(ColorValue {
            value: "#93c5fd".into()
        })
    );
    let root = writer.read(|doc| doc.node(&fx.desktop_root)).unwrap();
    assert_eq!(
        root.props.get(&PropKey::new("fill")),
        Some(&PropValue::Color(ColorValue {
            value: "oklch(1 0 0 / 10%)".into()
        }))
    );
    let variable = writer.read(|doc| doc.variable(&fx.primary)).unwrap();
    assert_eq!(variable.revision, 2);
}

#[test]
fn an_alias_cycle_is_rejected_with_its_chain() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let alias = VariableId::generate();
    let to_radius = VariableValue::Alias(TokenRef {
        variable_id: fx.radius.clone(),
    });
    writer
        .write(
            &maya(Role::Editor),
            &fx.request(
                library(1),
                vec![Op::CreateVariable(CreateVariable {
                    id: Some(alias.clone()),
                    collection_id: fx.theme.clone(),
                    name: "radius.card".into(),
                    value_type: VariableType::Dimension,
                    tier: VariableTier::Component,
                    values: BTreeMap::from([
                        (fx.light.clone(), to_radius.clone()),
                        (fx.dark.clone(), to_radius),
                    ]),
                    css_name: None,
                    description: String::new(),
                })],
            ),
        )
        .unwrap();
    let error = fails(writer.write(
        &maya(Role::Editor),
        &fx.request(
            library(2),
            vec![Op::UpdateVariable(UpdateVariable {
                variable_id: fx.radius.clone(),
                name: None,
                css_name: None,
                description: None,
                values: BTreeMap::from([(
                    fx.light.clone(),
                    VariableValue::Alias(TokenRef {
                        variable_id: alias.clone(),
                    }),
                )]),
            })],
        ),
    ));
    assert_eq!(error.code, ErrorCode::TokenCycle);
    assert!(
        error.message.contains("radius -> radius.card -> radius"),
        "{}",
        error.message
    );
    assert_eq!(error.details.op_index, Some(0));
    assert_eq!(writer.read(|doc| doc.project().library_revision), 2);
}

#[test]
fn a_used_variable_needs_a_replacement_to_be_deleted() {
    let fx = Fixture::new();
    let mut doc = fx.document();
    let mut card = frame(&NodeId::generate(), &fx.desktop, "Card");
    card.parent_id = Some(fx.desktop_root.clone());
    card.props.insert(
        PropKey::new("radius"),
        PropValue::Token(TokenRef {
            variable_id: fx.radius.clone(),
        }),
    );
    doc.seed_node(card);
    let writer = ProjectWriter::new(doc, Engine::new());
    let error = fails(writer.write(
        &maya(Role::Editor),
        &fx.request(
            library(1),
            vec![Op::DeleteVariable(DeleteVariable {
                variable_id: fx.radius.clone(),
                replacement: None,
            })],
        ),
    ));
    assert_eq!(error.code, ErrorCode::ReferencedByOthers);
    assert!(writer.read(|doc| doc.variable(&fx.radius)).is_some());
}

#[test]
fn renaming_a_variable_reports_its_new_css_name() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let outcome = writer
        .write(
            &maya(Role::Editor),
            &fx.request(
                library(1),
                vec![Op::UpdateVariable(UpdateVariable {
                    variable_id: fx.radius.clone(),
                    name: Some("corner".into()),
                    css_name: None,
                    description: None,
                    values: BTreeMap::new(),
                })],
            ),
        )
        .unwrap();
    assert_eq!(
        outcome.notices,
        vec![Notice::CssNameChanged {
            variable_id: fx.radius.clone(),
            from: "--radius".into(),
            to: "--corner".into(),
        }]
    );
}

#[test]
fn a_library_change_while_an_edit_is_checked_is_a_conflict() {
    let fx = Fixture::new();
    let mut doc = fx.document();
    let button = NodeId::generate();
    doc.seed_node(Node {
        parent_id: Some(fx.desktop_root.clone()),
        kind: NodeKind::Instance,
        instance: Some(InstanceData {
            component_id: fx.button.clone(),
            variants: BTreeMap::new(),
            props: BTreeMap::new(),
        }),
        ..frame(&button, &fx.desktop, "Save")
    });
    let writer = ProjectWriter::new(doc, Engine::new());
    let edit = fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![Op::SetInstance(SetInstance {
            node_id: button.clone(),
            component_id: None,
            variants: BTreeMap::from([("variant".to_owned(), "secondary".to_owned())]),
            props: BTreeMap::new(),
            reset: Vec::new(),
            reset_all: false,
        })],
    );
    let prepared = writer.prepare(&amber(), &edit).unwrap();
    writer
        .write(
            &maya(Role::Editor),
            &fx.request(
                library(1),
                vec![Op::UpdateComponent(UpdateComponent {
                    definition: Box::new(fx.button_definition(false)),
                    migration: None,
                })],
            ),
        )
        .unwrap();
    let error = fails(writer.commit(prepared));
    assert_eq!(error.code, ErrorCode::Conflict);
    assert!(
        error
            .message
            .starts_with("The library changed while this batch was being checked")
    );
    assert_eq!(error.details.op_index, Some(0));
    assert_eq!(revision(&writer, &fx.desktop), 1);
}

// ---- Layer ops ----

#[test]
fn layers_can_be_wrapped_unwrapped_duplicated_moved_and_deleted() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let (a, b) = (NodeId::generate(), NodeId::generate());
    writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 1)]),
                vec![fx.insert_into(
                    &fx.desktop,
                    &fx.desktop_root,
                    vec![with_id(text("A", "a"), &a), with_id(text("B", "b"), &b)],
                )],
            ),
        )
        .unwrap();
    let children = |writer: &ProjectWriter<MemoryDocument>, parent: &NodeId| {
        writer.read(|doc| {
            delight_engine::sorted_children(doc, &fx.desktop, Some(parent))
                .into_iter()
                .map(|node| node.name)
                .collect::<Vec<_>>()
        })
    };
    assert_eq!(children(&writer, &fx.desktop_root), ["A", "B"]);

    let group = NodeId::generate();
    let mut wrapper = text("Row", "");
    wrapper.kind = NodeKind::Frame;
    wrapper.props.clear();
    wrapper.id = Some(group.clone());
    writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 2)]),
                vec![Op::WrapNodes(WrapNodes {
                    node_ids: vec![a.clone(), b.clone()],
                    wrapper,
                })],
            ),
        )
        .unwrap();
    assert_eq!(children(&writer, &fx.desktop_root), ["Row"]);
    assert_eq!(children(&writer, &group), ["A", "B"]);

    writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 3)]),
                vec![Op::UnwrapNode(UnwrapNode {
                    node_id: group.clone(),
                })],
            ),
        )
        .unwrap();
    assert_eq!(children(&writer, &fx.desktop_root), ["A", "B"]);

    writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 4)]),
                vec![
                    Op::DuplicateNodes(DuplicateNodes {
                        node_ids: vec![a.clone()],
                        parent: None,
                        offset: None,
                    }),
                    Op::MoveNodes(MoveNodes {
                        node_ids: vec![b.clone()],
                        parent: Parent {
                            artboard_id: fx.desktop.clone(),
                            node_id: Some(fx.desktop_root.clone()),
                        },
                        position: Position::Start,
                    }),
                ],
            ),
        )
        .unwrap();
    assert_eq!(children(&writer, &fx.desktop_root), ["B", "A", "A"]);

    writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 5)]),
                vec![Op::DeleteNodes(DeleteNodes {
                    node_ids: vec![a.clone()],
                })],
            ),
        )
        .unwrap();
    assert_eq!(children(&writer, &fx.desktop_root), ["B", "A"]);
    assert!(writer.read(|doc| doc.node(&a)).is_none());
}

#[test]
fn replacing_markup_with_the_same_markup_changes_nothing() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let title = NodeId::generate();
    writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 1)]),
                vec![fx.insert_into(
                    &fx.desktop,
                    &fx.desktop_root,
                    vec![with_id(text("Title", "x"), &title)],
                )],
            ),
        )
        .unwrap();
    let outcome = writer
        .write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 2)]),
                vec![Op::ReplaceTsx(ReplaceTsx {
                    node_id: fx.desktop_root.clone(),
                    tsx: format!("same:{}", fx.desktop_root),
                })],
            ),
        )
        .unwrap();
    assert!(outcome.commit.unwrap().is_empty());
    assert!(outcome.result.artboards.is_empty());
    assert_eq!(
        outcome.result.checks.shadcn,
        CheckStatus::Skipped(delight_protocol::CheckNotRun {
            reason: "no_changes".into()
        })
    );
    assert_eq!(revision(&writer, &fx.desktop), 2);
}

// ---- Validation ----

fn patch(fx: &Fixture, key: &str, value: PropValue) -> WriteRequest {
    fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![Op::PatchNode(PatchNode {
            node_id: fx.desktop_root.clone(),
            name: None,
            visible: None,
            locked: None,
            set: BTreeMap::from([(PropKey::new(key), value)]),
            unset: Vec::new(),
            interactions: None,
        })],
    )
}

#[test]
fn property_values_are_checked_against_the_registry() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let number = |value, unit| PropValue::Number(NumberValue { value, unit });

    let error = fails(writer.write(&amber(), &patch(&fx, "fill", number(4.0, Unit::Px))));
    assert_eq!(error.code, ErrorCode::TypeMismatch);
    assert_eq!(error.details.path.as_deref(), Some("ops[0].set.fill"));

    let error = fails(writer.write(&amber(), &patch(&fx, "width", number(90.0, Unit::Deg))));
    assert_eq!(error.code, ErrorCode::UnitMismatch);

    let error = fails(writer.write(&amber(), &patch(&fx, "fillColor", number(1.0, Unit::None))));
    assert_eq!(error.code, ErrorCode::UnknownProperty);

    let error = fails(writer.write(
        &amber(),
        &patch(
            &fx,
            "radius",
            PropValue::Token(TokenRef {
                variable_id: fx.primary.clone(),
            }),
        ),
    ));
    assert_eq!(error.code, ErrorCode::TypeMismatch);

    writer
        .write(&amber(), &patch(&fx, "width", number(320.0, Unit::Px)))
        .unwrap();
    assert_eq!(revision(&writer, &fx.desktop), 2);
}

#[test]
fn a_shadow_color_binds_only_to_a_color_variable() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let shadow = |token: &VariableId| {
        PropValue::Shadows(ShadowsValue {
            value: vec![Shadow {
                x: 0.0,
                y: 2.0,
                blur: 8.0,
                spread: 0.0,
                color: "#2563eb".into(),
                color_token: Some(TokenRef {
                    variable_id: token.clone(),
                }),
                inset: false,
            }],
        })
    };

    let error = fails(writer.write(&amber(), &patch(&fx, "shadow", shadow(&fx.radius))));
    assert_eq!(error.code, ErrorCode::TypeMismatch);
    assert_eq!(
        error.details.path.as_deref(),
        Some("ops[0].set.shadow.value[0].colorToken")
    );

    writer
        .write(&amber(), &patch(&fx, "shadow", shadow(&fx.primary)))
        .unwrap();

    // The bound shadow counts as a use of the color variable.
    let error = fails(writer.write(
        &maya(Role::Editor),
        &fx.request(
            library(1),
            vec![Op::DeleteVariable(DeleteVariable {
                variable_id: fx.primary.clone(),
                replacement: None,
            })],
        ),
    ));
    assert_eq!(error.code, ErrorCode::ReferencedByOthers);
}

#[test]
fn recorded_exceptions_travel_as_library_changes() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let outcome = writer
        .write(
            &maya(Role::Editor),
            &fx.request(
                library(1),
                vec![Op::RecordException(RecordException {
                    id: None,
                    rule: "contrast".into(),
                    scope: ExceptionScope {
                        artboard_id: None,
                        node_id: Some(fx.desktop_root.clone()),
                        component_id: None,
                    },
                    reason: "Brand photo sits behind the text.".into(),
                    issue_id: None,
                })],
            ),
        )
        .unwrap();
    assert_eq!(outcome.result.library_revision, 2);
    let commit = outcome.commit.expect("the write commits");
    let exception = commit
        .changes
        .iter()
        .find_map(|change| match change {
            Change::ExceptionUpserted(changed) => Some(changed.exception.clone()),
            _ => None,
        })
        .expect("an exception change");
    assert_eq!(exception.revision, 2);
    assert!(writer.read(|doc| doc.exception(&exception.id)).is_some());

    let outcome = writer
        .write(
            &maya(Role::Editor),
            &fx.request(
                library(2),
                vec![Op::RemoveException(RemoveException {
                    exception_id: exception.id.clone(),
                })],
            ),
        )
        .unwrap();
    let commit = outcome.commit.expect("the write commits");
    assert!(commit.changes.iter().any(|change| matches!(
        change,
        Change::ExceptionRemoved(removed) if removed.id == exception.id.to_string()
    )));
    assert!(writer.read(|doc| doc.exception(&exception.id)).is_none());
}

#[test]
fn request_limits_are_enforced() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let op = fx.insert_into(&fx.desktop, &fx.desktop_root, vec![text("T", "t")]);
    let error = fails(writer.write(
        &amber(),
        &fx.request(on(&[(&fx.desktop, 1)]), vec![op; 501]),
    ));
    assert_eq!(error.code, ErrorCode::PayloadTooLarge);

    let error = fails(writer.write(&amber(), &fx.request(on(&[(&fx.desktop, 1)]), Vec::new())));
    assert_eq!(error.code, ErrorCode::InvalidRequest);

    let mut wrong_project = patch(
        &fx,
        "width",
        PropValue::Number(NumberValue {
            value: 10.0,
            unit: Unit::Px,
        }),
    );
    wrong_project.project_id = ProjectId::generate();
    assert_eq!(
        fails(writer.write(&amber(), &wrong_project)).code,
        ErrorCode::NotFound
    );

    // A library op without `expect.library` says what is missing.
    let error = fails(writer.write(
        &maya(Role::Editor),
        &fx.request(
            on(&[]),
            vec![Op::DeleteVariable(DeleteVariable {
                variable_id: fx.primary.clone(),
                replacement: None,
            })],
        ),
    ));
    assert_eq!(error.code, ErrorCode::InvalidRequest);
    assert_eq!(error.details.path.as_deref(), Some("expect.library"));

    // Changing layers on an artboard the batch did not name is refused.
    let error = fails(writer.write(
        &amber(),
        &fx.request(
            on(&[(&fx.desktop, 1)]),
            vec![fx.insert_into(&fx.mobile, &fx.mobile_root, vec![text("T", "t")])],
        ),
    ));
    assert_eq!(error.code, ErrorCode::InvalidRequest);
    assert_eq!(
        error.details.path,
        Some(format!("expect.artboards.{}", fx.mobile))
    );
}

// ---- Roles and policy ----

#[test]
fn viewers_and_editors_are_limited() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let error = fails(writer.write(
        &maya(Role::Viewer),
        &patch(
            &fx,
            "width",
            PropValue::Number(NumberValue {
                value: 10.0,
                unit: Unit::Px,
            }),
        ),
    ));
    assert_eq!(error.code, ErrorCode::PermissionDenied);

    let strict = Policy {
        enforcement: Enforcement::Strict,
        rules: Vec::new(),
    };
    let set_policy = fx.request(
        library(1),
        vec![Op::SetPolicy(SetPolicy {
            policy: strict.clone(),
        })],
    );
    let error = fails(writer.write(&maya(Role::Editor), &set_policy));
    assert_eq!(error.code, ErrorCode::PermissionDenied);
    assert_eq!(error.details.op_index, Some(0));

    let outcome = writer.write(&maya(Role::Maintainer), &set_policy).unwrap();
    assert_eq!(outcome.result.library_revision, 2);
    assert_eq!(writer.read(|doc| doc.policy()), strict);
}

#[test]
fn strict_mode_without_checks_saves_nothing_and_guided_saves() {
    let fx = Fixture::new();
    let mut doc = fx.document();
    doc.seed_policy(Policy {
        enforcement: Enforcement::Strict,
        rules: vec![RuleConfig {
            rule: "no-raw-colors".into(),
            level: RuleLevel::Blocking,
            allow: Vec::new(),
        }],
    });
    let writer = ProjectWriter::new(doc, Engine::new());
    let request = fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![fx.insert_into(&fx.desktop, &fx.desktop_root, vec![text("Title", "x")])],
    );
    let error = fails(writer.write(&amber(), &request));
    assert_eq!(error.code, ErrorCode::PolicyBlocked);
    assert_eq!(writer.read(MemoryDocument::node_count), 2);
    assert_eq!(revision(&writer, &fx.desktop), 1);

    let guided = fx.writer();
    let outcome = guided.write(&amber(), &request).unwrap();
    assert_eq!(outcome.result.checks.structure, CheckStatus::Passed);
    // An unperformed check is never reported as passed.
    assert!(matches!(
        outcome.result.checks.shadcn,
        CheckStatus::Unavailable(_)
    ));
    assert!(matches!(
        outcome.result.checks.visual,
        CheckStatus::Unavailable(_)
    ));
}

#[test]
fn a_dry_run_commits_nothing() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let mut request = fx.request(
        on(&[(&fx.desktop, 1)]),
        vec![fx.insert_into(&fx.desktop, &fx.desktop_root, vec![text("Title", "x")])],
    );
    request.dry_run = true;
    let outcome = writer.write(&amber(), &request).unwrap();
    assert!(outcome.commit.is_none());
    assert!(outcome.result.dry_run.is_some());
    assert!(outcome.result.created.is_empty());
    assert_eq!(writer.read(MemoryDocument::node_count), 2);
    assert_eq!(revision(&writer, &fx.desktop), 1);
    assert_eq!(writer.read(MemoryDocument::receipt_count), 0);
    // The same operation ID can still be used for the real write.
    request.dry_run = false;
    writer.write(&amber(), &request).unwrap();
    assert_eq!(revision(&writer, &fx.desktop), 2);
}

// ---- Fairness ----

#[test]
fn a_flooding_agent_does_not_starve_another() {
    let fx = Fixture::new();
    let writer = fx.writer();
    let mut queue: FairQueue<(WriteContext, ArtboardId, NodeId, String)> =
        FairQueue::new(QueueLimits {
            per_caller: 2000,
            total: 4000,
        });
    let (flooder, other) = (amber(), cobalt());
    for i in 0..1000 {
        queue
            .push(
                "amber",
                (
                    flooder.clone(),
                    fx.desktop.clone(),
                    fx.desktop_root.clone(),
                    format!("n{i}"),
                ),
            )
            .unwrap();
    }
    queue
        .push(
            "cobalt",
            (
                other.clone(),
                fx.mobile.clone(),
                fx.mobile_root.clone(),
                "mine".into(),
            ),
        )
        .unwrap();
    let mut served = 0;
    let mut cobalt_served_at = None;
    while let Some((caller, (ctx, artboard, root, name))) = queue.pop() {
        served += 1;
        let request = fx.request(
            on(&[(&artboard, revision(&writer, &artboard))]),
            vec![fx.insert_into(&artboard, &root, vec![text(&name, "x")])],
        );
        writer.write(&ctx, &request).unwrap();
        if caller == "cobalt" {
            cobalt_served_at = Some(served);
        }
    }
    assert_eq!(served, 1001);
    assert_eq!(cobalt_served_at, Some(2));
    assert_eq!(writer.read(MemoryDocument::node_count), 1003);

    // With the default limits the flooder is told to slow down while the
    // other agent still gets in.
    let mut queue = FairQueue::default();
    let mut limited = None;
    for i in 0..100 {
        if let Err(error) = queue.push("amber", i) {
            limited = Some(error);
            break;
        }
    }
    let limited = limited.expect("the flood is limited");
    assert_eq!(limited.code, ErrorCode::RateLimited);
    assert!(limited.details.retry_after_ms.is_some());
    queue.push("cobalt", 0).unwrap();
}

// ---- Prototypes ----

mod prototypes {
    use super::*;
    use delight_protocol::{
        Action, Animation, DeleteArtboard, DuplicateArtboard, DuplicatePage, Easing, Edge, Flow,
        Interaction, Navigate, OpenUrl, SetValue, TargetNode, ToggleValue, Transition, Trigger,
        UpdateArtboard,
    };

    fn click(action: Action) -> Interaction {
        Interaction {
            trigger: Trigger::Click,
            action,
            intent: None,
        }
    }

    fn navigate(to: &ArtboardId, animation: Option<Animation>) -> Interaction {
        click(Action::Navigate(Navigate {
            artboard_id: to.clone(),
            transition: animation.map(|animation| Transition {
                animation,
                from: None,
                duration_ms: 300,
                easing: Easing::EaseOut,
            }),
        }))
    }

    fn set_interactions(node: &NodeId, interactions: Vec<Interaction>) -> Op {
        Op::PatchNode(PatchNode {
            node_id: node.clone(),
            name: None,
            visible: None,
            locked: None,
            set: BTreeMap::new(),
            unset: Vec::new(),
            interactions: Some(interactions),
        })
    }

    /// A Pay button on the desktop artboard, at desktop revision 2.
    fn with_button(fx: &Fixture, writer: &ProjectWriter<MemoryDocument>) -> NodeId {
        let pay = NodeId::generate();
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 1)]),
                    vec![fx.insert_into(
                        &fx.desktop,
                        &fx.desktop_root,
                        vec![with_id(fx.button_instance("Pay", "Pay now"), &pay)],
                    )],
                ),
            )
            .unwrap();
        pay
    }

    fn stored(writer: &ProjectWriter<MemoryDocument>, id: &NodeId) -> Vec<Interaction> {
        writer.read(|doc| doc.node(id).unwrap().interactions)
    }

    #[test]
    fn interactions_are_stored_with_their_transitions_filled_in() {
        let fx = Fixture::new();
        let writer = fx.writer();
        let pay = with_button(&fx, &writer);
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 2)]),
                    vec![set_interactions(
                        &pay,
                        vec![
                            navigate(&fx.mobile, Some(Animation::Push)),
                            Interaction {
                                trigger: Trigger::WhileHovering,
                                action: Action::Set(SetValue {
                                    node_id: None,
                                    name: "variant".into(),
                                    value: ScalarValue::String("secondary".into()),
                                }),
                                intent: Some("Show it can be pressed".into()),
                            },
                            click(Action::Toggle(ToggleValue {
                                node_id: Some(pay.clone()),
                                name: "variant".into(),
                            })),
                        ],
                    )],
                ),
            )
            .unwrap();
        let list = stored(&writer, &pay);
        assert_eq!(list.len(), 3);
        let Action::Navigate(go) = &list[0].action else {
            panic!("navigate first");
        };
        assert_eq!(go.transition.as_ref().unwrap().from, Some(Edge::Right));
    }

    #[test]
    fn new_interactions_must_name_what_exists() {
        let fx = Fixture::new();
        let writer = fx.writer();
        let pay = with_button(&fx, &writer);
        let attempt = |interaction: Interaction| {
            fails(writer.write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 2)]),
                    vec![set_interactions(&pay, vec![interaction])],
                ),
            ))
        };

        let error = attempt(navigate(&ArtboardId::generate(), None));
        assert_eq!(error.code, ErrorCode::NotFound);
        assert_eq!(
            error.details.path.as_deref(),
            Some("ops[0].interactions[0].action.artboardId")
        );

        let error = attempt(click(Action::Show(TargetNode {
            node_id: NodeId::generate(),
        })));
        assert_eq!(error.code, ErrorCode::NotFound);

        let error = attempt(click(Action::Set(SetValue {
            node_id: None,
            name: "variant".into(),
            value: ScalarValue::String("tertiary".into()),
        })));
        assert_eq!(error.code, ErrorCode::TypeMismatch);

        let error = attempt(click(Action::Set(SetValue {
            node_id: None,
            name: "colour".into(),
            value: ScalarValue::String("red".into()),
        })));
        assert_eq!(error.code, ErrorCode::UnknownProperty);

        let error = attempt(click(Action::Toggle(ToggleValue {
            node_id: None,
            name: "label".into(),
        })));
        assert_eq!(error.code, ErrorCode::InvalidOp);

        let error = attempt(click(Action::Set(SetValue {
            node_id: Some(fx.desktop_root.clone()),
            name: "variant".into(),
            value: ScalarValue::String("primary".into()),
        })));
        assert_eq!(error.code, ErrorCode::InvalidOp);

        let error = attempt(click(Action::OpenUrl(OpenUrl {
            url: "javascript:alert(1)".into(),
        })));
        assert_eq!(error.code, ErrorCode::InvalidOp);

        let error = attempt(Interaction {
            trigger: Trigger::KeyDown(delight_protocol::KeyTrigger {
                shortcut: "Hyper+K".into(),
            }),
            action: Action::Back(delight_protocol::Back::default()),
            intent: None,
        });
        assert_eq!(error.code, ErrorCode::InvalidOp);

        let error = fails(writer.write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 2)]),
                vec![set_interactions(
                    &pay,
                    vec![navigate(&fx.mobile, None), navigate(&fx.mobile, None)],
                )],
            ),
        ));
        assert_eq!(error.code, ErrorCode::InvalidOp);
        assert_eq!(
            error.details.path.as_deref(),
            Some("ops[0].interactions[1]")
        );
        assert!(stored(&writer, &pay).is_empty());
    }

    #[test]
    fn a_link_to_a_deleted_screen_never_blocks_other_edits() {
        let fx = Fixture::new();
        let writer = fx.writer();
        let pay = with_button(&fx, &writer);
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 2)]),
                    vec![set_interactions(&pay, vec![navigate(&fx.mobile, None)])],
                ),
            )
            .unwrap();
        writer
            .write(
                &amber(),
                &fx.request(
                    document(1),
                    vec![Op::DeleteArtboard(DeleteArtboard {
                        artboard_id: fx.mobile.clone(),
                    })],
                ),
            )
            .unwrap();

        // Renaming the layer keeps the dangling link without checking it.
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 3)]),
                    vec![Op::PatchNode(PatchNode {
                        node_id: pay.clone(),
                        name: Some("Pay now button".into()),
                        visible: None,
                        locked: None,
                        set: BTreeMap::new(),
                        unset: Vec::new(),
                        interactions: None,
                    })],
                ),
            )
            .unwrap();
        // Replacing the markup with itself keeps it too.
        let outcome = writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 4)]),
                    vec![Op::ReplaceTsx(ReplaceTsx {
                        node_id: pay.clone(),
                        tsx: format!("same:{pay}"),
                    })],
                ),
            )
            .unwrap();
        assert!(outcome.commit.unwrap().is_empty());
        // Adding a valid interaction beside it is fine; the old link stays.
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 4)]),
                    vec![set_interactions(
                        &pay,
                        vec![
                            navigate(&fx.mobile, None),
                            click(Action::Back(delight_protocol::Back::default())),
                        ],
                    )],
                ),
            )
            .unwrap();
        assert_eq!(stored(&writer, &pay).len(), 2);
        // A new link to a missing screen is still refused.
        let error = fails(writer.write(
            &amber(),
            &fx.request(
                on(&[(&fx.desktop, 5)]),
                vec![set_interactions(
                    &pay,
                    vec![navigate(&ArtboardId::generate(), None)],
                )],
            ),
        ));
        assert_eq!(error.code, ErrorCode::NotFound);
    }

    #[test]
    fn a_layer_written_later_in_the_same_op_can_be_named() {
        let fx = Fixture::new();
        let writer = fx.writer();
        let (pay, hint) = (NodeId::generate(), NodeId::generate());
        let mut button = with_id(fx.button_instance("Pay", "Pay now"), &pay);
        button.interactions = vec![click(Action::Show(TargetNode {
            node_id: hint.clone(),
        }))];
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 1)]),
                    vec![fx.insert_into(
                        &fx.desktop,
                        &fx.desktop_root,
                        vec![button, with_id(text("Hint", "Card saved"), &hint)],
                    )],
                ),
            )
            .unwrap();
        assert_eq!(stored(&writer, &pay).len(), 1);
    }

    #[test]
    fn duplicates_point_layer_targets_at_their_copies() {
        let fx = Fixture::new();
        let writer = fx.writer();
        let (card, pay, hint) = (NodeId::generate(), NodeId::generate(), NodeId::generate());
        let mut frame = text("Card", "");
        frame.kind = NodeKind::Frame;
        frame.props.clear();
        frame.id = Some(card.clone());
        let mut button = with_id(fx.button_instance("Pay", "Pay now"), &pay);
        button.parent_id = Some(card.clone());
        button.interactions = vec![
            click(Action::Show(TargetNode {
                node_id: hint.clone(),
            })),
            navigate(&fx.mobile, None),
        ];
        let mut note = with_id(text("Hint", "Card saved"), &hint);
        note.parent_id = Some(card.clone());
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 1)]),
                    vec![fx.insert_into(&fx.desktop, &fx.desktop_root, vec![frame, button, note])],
                ),
            )
            .unwrap();
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 2)]),
                    vec![Op::DuplicateNodes(DuplicateNodes {
                        node_ids: vec![card.clone()],
                        parent: None,
                        offset: None,
                    })],
                ),
            )
            .unwrap();
        writer.read(|doc| {
            let copies: Vec<Node> =
                delight_engine::sorted_children(doc, &fx.desktop, Some(&fx.desktop_root))
                    .into_iter()
                    .filter(|node| node.id != card)
                    .collect();
            let copy = &copies[0];
            let kids = delight_engine::sorted_children(doc, &fx.desktop, Some(&copy.id));
            let button = kids.iter().find(|node| node.name == "Pay").unwrap();
            let hint_copy = kids.iter().find(|node| node.name == "Hint").unwrap();
            assert_eq!(button.interactions[0].node(), Some(&hint_copy.id));
            assert_eq!(button.interactions[1].artboard(), Some(&fx.mobile));
        });

        // A duplicated page links its own screens to each other; a
        // duplicated artboard is not a second start of the same flow.
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 3)]),
                    vec![Op::UpdateArtboard(UpdateArtboard {
                        artboard_id: fx.desktop.clone(),
                        name: None,
                        x: None,
                        y: None,
                        width: None,
                        height: None,
                        modes: None,
                        locked: None,
                        flow: Some(Flow {
                            name: "Checkout".into(),
                            description: String::new(),
                        }),
                        remove_flow: false,
                    })],
                ),
            )
            .unwrap();
        let copy_page = PageId::generate();
        writer
            .write(
                &amber(),
                &fx.request(
                    document(1),
                    vec![
                        Op::DuplicatePage(DuplicatePage {
                            page_id: fx.page.clone(),
                            id: Some(copy_page.clone()),
                            name: None,
                        }),
                        Op::DuplicateArtboard(DuplicateArtboard {
                            artboard_id: fx.desktop.clone(),
                            id: None,
                            page_id: None,
                            name: None,
                            x: None,
                            y: None,
                        }),
                    ],
                ),
            )
            .unwrap();
        writer.read(|doc| {
            let copied = doc.artboards_on_page(&copy_page);
            let desktop_copy = copied
                .iter()
                .find(|artboard| artboard.name == "Billing settings / Desktop")
                .unwrap();
            let mobile_copy = copied
                .iter()
                .find(|artboard| artboard.name == "Billing settings / Mobile")
                .unwrap();
            assert_eq!(
                desktop_copy.flow.as_ref().map(|f| f.name.as_str()),
                Some("Checkout")
            );
            let mut linked = false;
            let mut stack = vec![None];
            while let Some(parent) = stack.pop() {
                for node in doc.children(&desktop_copy.id, parent.as_ref()) {
                    if node.name == "Pay" {
                        assert_eq!(node.interactions[1].artboard(), Some(&mobile_copy.id));
                        linked = true;
                    }
                    stack.push(Some(node.id));
                }
            }
            assert!(linked);
            let same_page_copy = doc
                .artboards_on_page(&fx.page)
                .into_iter()
                .find(|artboard| artboard.name == "Billing settings / Desktop copy")
                .unwrap();
            assert_eq!(same_page_copy.flow, None);
        });
    }

    #[test]
    fn flows_start_end_and_are_checked() {
        let fx = Fixture::new();
        let writer = fx.writer();
        let update = |flow: Option<Flow>, remove_flow: bool| {
            Op::UpdateArtboard(UpdateArtboard {
                artboard_id: fx.mobile.clone(),
                name: None,
                x: None,
                y: None,
                width: None,
                height: None,
                modes: None,
                locked: None,
                flow,
                remove_flow,
            })
        };
        let checkout = Flow {
            name: "Checkout".into(),
            description: "Cart to receipt.".into(),
        };
        writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.mobile, 1)]),
                    vec![update(Some(checkout.clone()), false)],
                ),
            )
            .unwrap();
        assert_eq!(
            writer.read(|doc| doc.artboard(&fx.mobile).unwrap().flow),
            Some(checkout.clone())
        );
        let error = fails(writer.write(
            &amber(),
            &fx.request(on(&[(&fx.mobile, 2)]), vec![update(Some(checkout), true)]),
        ));
        assert_eq!(error.code, ErrorCode::InvalidOp);
        let error = fails(writer.write(
            &amber(),
            &fx.request(
                on(&[(&fx.mobile, 2)]),
                vec![update(
                    Some(Flow {
                        name: "  ".into(),
                        description: String::new(),
                    }),
                    false,
                )],
            ),
        ));
        assert_eq!(error.code, ErrorCode::InvalidOp);
        writer
            .write(
                &amber(),
                &fx.request(on(&[(&fx.mobile, 2)]), vec![update(None, true)]),
            )
            .unwrap();
        assert_eq!(
            writer.read(|doc| doc.artboard(&fx.mobile).unwrap().flow),
            None
        );
    }

    #[test]
    fn markup_can_name_a_screen_by_its_name() {
        let fx = Fixture::new();
        let writer = fx.writer();
        let insert = |name: &str| {
            Op::InsertTsx(InsertTsx {
                parent: Parent {
                    artboard_id: fx.desktop.clone(),
                    node_id: Some(fx.desktop_root.clone()),
                },
                position: Position::End,
                tsx: format!("link:{name}"),
            })
        };
        let outcome = writer
            .write(
                &amber(),
                &fx.request(
                    on(&[(&fx.desktop, 1)]),
                    vec![insert("Billing settings / Mobile")],
                ),
            )
            .unwrap();
        let created = NodeId(outcome.result.created[0].id.clone());
        assert_eq!(stored(&writer, &created)[0].artboard(), Some(&fx.mobile));

        let error = fails(writer.write(
            &amber(),
            &fx.request(on(&[(&fx.desktop, 2)]), vec![insert("Nowhere")]),
        ));
        assert_eq!(error.code, ErrorCode::InvalidTsx);
        assert_eq!(error.details.line, Some(2));
    }
}
