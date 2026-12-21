//! Undo and redo per actor, run against the write engine's in-memory
//! document.

use delight_engine::{DocumentRead, Engine, MemoryDocument, ProjectWriter, Role, WriteContext};
use delight_protocol::{
    Actor, ActorId, ActorKind, AgentInfo, AgentSessionId, Artboard, ArtboardId, ClientInfo,
    ClientKind, CollectionId, ColorValue, DeleteNodes, DeletePage, ErrorCode, Expectations,
    InsertNodes, Mode, ModeId, MoveNodes, NewNode, Node, NodeId, NodeKind, NumberValue, Op,
    OperationId, Page, PageId, Parent, PatchNode, Position, Project, ProjectId, PropKey, PropValue,
    ProtocolError, StringValue, Unit, UpdateCollection, UpdateVariable, Variable,
    VariableCollection, VariableId, VariableTier, VariableType, VariableValue, WriteRequest,
    WriteResult,
};
use delight_undo::{Clock, Config, Source, StepKind, UndoService};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

// ---- Fixture ----

struct TestClock(AtomicU64);

impl Clock for TestClock {
    fn now_ms(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

struct Ids {
    project: ProjectId,
    page: PageId,
    other_page: PageId,
    board: ArtboardId,
    other_board: ArtboardId,
    root: NodeId,
    card: NodeId,
    title: NodeId,
    sidebar: NodeId,
    note: NodeId,
    theme: CollectionId,
    light: ModeId,
    radius: VariableId,
}

impl Ids {
    fn new() -> Self {
        Self {
            project: ProjectId::generate(),
            page: PageId::generate(),
            other_page: PageId::generate(),
            board: ArtboardId::generate(),
            other_board: ArtboardId::generate(),
            root: NodeId::generate(),
            card: NodeId::generate(),
            title: NodeId::generate(),
            sidebar: NodeId::generate(),
            note: NodeId::generate(),
            theme: CollectionId::generate(),
            light: ModeId::generate(),
            radius: VariableId::generate(),
        }
    }
}

fn color(value: &str) -> PropValue {
    PropValue::Color(ColorValue {
        value: value.into(),
    })
}

fn px(value: f64) -> PropValue {
    PropValue::Number(NumberValue {
        value,
        unit: Unit::Px,
    })
}

fn words(value: &str) -> PropValue {
    PropValue::String(StringValue {
        value: value.into(),
    })
}

fn rem(value: f64) -> VariableValue {
    VariableValue::Dimension(NumberValue {
        value,
        unit: Unit::Rem,
    })
}

#[allow(clippy::too_many_arguments)]
fn node(
    id: &NodeId,
    board: &ArtboardId,
    parent: Option<&NodeId>,
    order: &str,
    kind: NodeKind,
    name: &str,
    visible: bool,
    props: Vec<(&str, PropValue)>,
) -> Node {
    Node {
        id: id.clone(),
        artboard_id: board.clone(),
        parent_id: parent.cloned(),
        order: order.into(),
        kind,
        name: name.into(),
        visible,
        locked: false,
        props: props
            .into_iter()
            .map(|(key, value)| (PropKey::new(key), value))
            .collect(),
        instance: None,
        slot: None,
        last_edited_by: None,
        last_edited_revision: 1,
        interactions: Vec::new(),
    }
}

fn artboard(id: &ArtboardId, page: &PageId, name: &str, x: f64) -> Artboard {
    Artboard {
        id: id.clone(),
        page_id: page.clone(),
        name: name.into(),
        order: "a0".into(),
        x,
        y: 40.0,
        width: 1440.0,
        height: 900.0,
        revision: 1,
        modes: BTreeMap::new(),
        locked: false,
        last_edited_by: None,
        flow: None,
    }
}

fn document(ids: &Ids) -> MemoryDocument {
    let mut doc = MemoryDocument::new(ids.project.clone(), "Billing");
    doc.seed_revisions(0, 1, 1);
    doc.seed_page(Page {
        id: ids.page.clone(),
        name: "Settings".into(),
        order: "a0".into(),
    });
    doc.seed_page(Page {
        id: ids.other_page.clone(),
        name: "Archive".into(),
        order: "a1".into(),
    });
    doc.seed_artboard(artboard(&ids.board, &ids.page, "Desktop", 0.0));
    doc.seed_artboard(artboard(
        &ids.other_board,
        &ids.other_page,
        "Old desktop",
        200.0,
    ));
    let frame = NodeKind::Frame;
    doc.seed_node(node(
        &ids.root,
        &ids.board,
        None,
        "a0",
        frame,
        "Page",
        true,
        vec![],
    ));
    doc.seed_node(node(
        &ids.card,
        &ids.board,
        Some(&ids.root),
        "a0",
        frame,
        "Card",
        true,
        vec![("fill", color("#111111"))],
    ));
    doc.seed_node(node(
        &ids.title,
        &ids.board,
        Some(&ids.card),
        "a0",
        NodeKind::Text,
        "Title",
        false,
        vec![("content", words("Billing"))],
    ));
    doc.seed_node(node(
        &ids.sidebar,
        &ids.board,
        Some(&ids.root),
        "a1",
        frame,
        "Sidebar",
        true,
        vec![],
    ));
    doc.seed_node(node(
        &ids.note,
        &ids.other_board,
        None,
        "a0",
        NodeKind::Text,
        "Note",
        true,
        vec![("content", words("Kept for later"))],
    ));
    doc.seed_collection(VariableCollection {
        id: ids.theme.clone(),
        name: "Theme".into(),
        modes: vec![Mode {
            id: ids.light.clone(),
            name: "Light".into(),
        }],
        default_mode_id: ids.light.clone(),
        order: "a0".into(),
    });
    doc.seed_variable(Variable {
        id: ids.radius.clone(),
        collection_id: ids.theme.clone(),
        name: "radius".into(),
        value_type: VariableType::Dimension,
        tier: VariableTier::Semantic,
        values: BTreeMap::from([(ids.light.clone(), rem(0.5))]),
        css_name: "--radius".into(),
        description: String::new(),
        revision: 1,
    });
    doc
}

fn person(name: &str) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Person,
        display_name: name.into(),
        color: "#6366f1".into(),
        agent: None,
    }
}

fn agent(name: &str) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Agent,
        display_name: name.into(),
        color: "#f59e0b".into(),
        agent: Some(AgentInfo {
            session_id: AgentSessionId::generate(),
            client: ClientInfo {
                name: "codex".into(),
                version: "1.0.0".into(),
            },
            client_kind: ClientKind::Codex,
            model: "gpt-6.3-astra".into(),
            reasoning_effort: "high".into(),
        }),
    }
}

/// The project, the undo service and two actors: Maya, a person, and
/// Amber Falcon, an agent.
struct World {
    ids: Ids,
    writer: ProjectWriter<MemoryDocument>,
    service: UndoService,
    clock: Arc<TestClock>,
    maya: Actor,
    amber: Actor,
    /// How many times every layer of an artboard was read.
    artboard_reads: AtomicUsize,
}

/// Reads the in-memory document the way the server reads the runtime.
struct Reader<'a> {
    world: &'a World,
}

impl Source for Reader<'_> {
    fn project(&self) -> Result<Project, ProtocolError> {
        Ok(self.world.writer.read(|doc| doc.project()))
    }

    fn pages(&self) -> Result<Vec<Page>, ProtocolError> {
        Ok(self.world.writer.read(|doc| doc.pages()))
    }

    fn artboards(&self) -> Result<Vec<Artboard>, ProtocolError> {
        Ok(self.world.writer.read(|doc| {
            doc.pages()
                .iter()
                .flat_map(|page| doc.artboards_on_page(&page.id))
                .collect()
        }))
    }

    fn nodes(&self, artboard: &ArtboardId) -> Result<Vec<Node>, ProtocolError> {
        self.world.artboard_reads.fetch_add(1, Ordering::SeqCst);
        Ok(self.world.writer.read(|doc| {
            let mut out = Vec::new();
            let mut parents: Vec<Option<NodeId>> = vec![None];
            while let Some(parent) = parents.pop() {
                for child in doc.children(artboard, parent.as_ref()) {
                    parents.push(Some(child.id.clone()));
                    out.push(child);
                }
            }
            out
        }))
    }

    fn locate_node(&self, node: &NodeId) -> Result<Option<ArtboardId>, ProtocolError> {
        Ok(self
            .world
            .writer
            .read(|doc| doc.node(node).map(|node| node.artboard_id)))
    }

    fn node(&self, id: &NodeId) -> Result<Option<Node>, ProtocolError> {
        Ok(self.world.writer.read(|doc| doc.node(id)))
    }

    fn subtree(&self, id: &NodeId) -> Result<Vec<Node>, ProtocolError> {
        Ok(self.world.writer.read(|doc| {
            let Some(root) = doc.node(id) else {
                return Vec::new();
            };
            let mut out = Vec::new();
            let mut next = vec![root];
            while let Some(node) = next.pop() {
                next.extend(doc.children(&node.artboard_id, Some(&node.id)));
                out.push(node);
            }
            out
        }))
    }

    fn variables(&self) -> Result<Vec<Variable>, ProtocolError> {
        Ok(self.world.writer.read(|doc| doc.variables()))
    }

    fn component(
        &self,
        id: &delight_protocol::ComponentId,
    ) -> Result<Option<delight_protocol::ComponentDefinition>, ProtocolError> {
        Ok(self.world.writer.read(|doc| doc.component(id)))
    }

    fn actor(&self, id: &ActorId) -> Option<Actor> {
        [&self.world.maya, &self.world.amber]
            .into_iter()
            .find(|actor| actor.id == *id)
            .cloned()
    }
}

const MAYA: &str = "maya";
const AMBER: &str = "session:amber";

impl World {
    fn new() -> Self {
        Self::with_config(Config::default())
    }

    fn with_config(config: Config) -> Self {
        let ids = Ids::new();
        let writer = ProjectWriter::new(document(&ids), Engine::new());
        let clock = Arc::new(TestClock(AtomicU64::new(1_000_000)));
        Self {
            ids,
            writer,
            service: UndoService::with_clock(config, clock.clone()),
            clock,
            maya: person("Maya"),
            amber: agent("Amber Falcon"),
            artboard_reads: AtomicUsize::new(0),
        }
    }

    fn reader(&self) -> Reader<'_> {
        Reader { world: self }
    }

    fn later(&self, ms: u64) {
        self.clock.0.fetch_add(ms, Ordering::SeqCst);
    }

    /// Every revision as it is now, so a write is never stale.
    fn expect(&self) -> Expectations {
        let project = self.writer.read(|doc| doc.project());
        Expectations {
            generation: project.generation,
            artboards: self
                .reader()
                .artboards()
                .unwrap()
                .into_iter()
                .map(|artboard| (artboard.id, artboard.revision))
                .collect(),
            library: Some(project.library_revision),
            document: Some(project.document_revision),
        }
    }

    fn owner(&self, actor: &Actor) -> &'static str {
        if actor.id == self.maya.id {
            MAYA
        } else {
            AMBER
        }
    }

    /// Writes as an actor through the undo service, the way the server
    /// does.
    fn write(&self, actor: &Actor, label: &str, ops: Vec<Op>) -> WriteResult {
        self.try_write(actor, label, ops)
            .expect("the write commits")
    }

    fn try_write(
        &self,
        actor: &Actor,
        label: &str,
        ops: Vec<Op>,
    ) -> Result<WriteResult, ProtocolError> {
        let request = WriteRequest {
            project_id: self.ids.project.clone(),
            operation_id: OperationId::generate(),
            expect: self.expect(),
            ops,
            dry_run: false,
            label: Some(label.into()),
        };
        let reader = self.reader();
        let capture = self.service.begin(&reader, &request).unwrap();
        let context = WriteContext::new(actor.clone(), Role::Editor);
        let result = self.writer.write(&context, &request)?.result;
        self.service
            .record(&reader, self.owner(actor), actor, capture, &result);
        Ok(result)
    }

    fn undo(&self, actor: &Actor) -> Result<WriteResult, ProtocolError> {
        self.undo_with(actor, &OperationId::generate())
    }

    fn undo_with(&self, actor: &Actor, id: &OperationId) -> Result<WriteResult, ProtocolError> {
        let context = WriteContext::new(actor.clone(), Role::Editor);
        self.service.undo(
            &self.reader(),
            &self.ids.project,
            self.owner(actor),
            actor,
            id,
            |request| {
                self.writer
                    .write(&context, request)
                    .map(|outcome| outcome.result)
            },
        )
    }

    fn redo(&self, actor: &Actor) -> Result<WriteResult, ProtocolError> {
        let context = WriteContext::new(actor.clone(), Role::Editor);
        self.service.redo(
            &self.reader(),
            &self.ids.project,
            self.owner(actor),
            actor,
            &OperationId::generate(),
            |request| {
                self.writer
                    .write(&context, request)
                    .map(|outcome| outcome.result)
            },
        )
    }

    fn node(&self, id: &NodeId) -> Option<Node> {
        self.writer.read(|doc| doc.node(id))
    }

    fn prop(&self, id: &NodeId, key: &str) -> Option<PropValue> {
        self.node(id)
            .and_then(|node| node.props.get(&PropKey::new(key)).cloned())
    }

    fn children(&self, parent: &NodeId) -> Vec<NodeId> {
        let artboard = self.node(parent).unwrap().artboard_id;
        // The document lists children by ID; the canvas shows them by order.
        let mut children = self
            .writer
            .read(|doc| doc.children(&artboard, Some(parent)));
        children.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        children.into_iter().map(|node| node.id).collect()
    }

    fn undo_count(&self, owner: &str) -> usize {
        self.service.steps(&self.ids.project, owner).0.len()
    }
}

fn patch(id: &NodeId, set: Vec<(&str, PropValue)>) -> Op {
    Op::PatchNode(PatchNode {
        node_id: id.clone(),
        name: None,
        visible: None,
        locked: None,
        set: set
            .into_iter()
            .map(|(key, value)| (PropKey::new(key), value))
            .collect(),
        unset: Vec::new(),
        interactions: None,
    })
}

fn rename(id: &NodeId, name: &str) -> Op {
    Op::PatchNode(PatchNode {
        node_id: id.clone(),
        name: Some(name.into()),
        visible: None,
        locked: None,
        set: BTreeMap::new(),
        unset: Vec::new(),
        interactions: None,
    })
}

fn lock(id: &NodeId, locked: bool) -> Op {
    Op::PatchNode(PatchNode {
        node_id: id.clone(),
        name: None,
        visible: None,
        locked: Some(locked),
        set: BTreeMap::new(),
        unset: Vec::new(),
        interactions: None,
    })
}

fn conflict(result: Result<WriteResult, ProtocolError>) -> ProtocolError {
    match result {
        Ok(result) => panic!("expected undo to stop, but it wrote {result:?}"),
        Err(error) => {
            assert_eq!(error.code, ErrorCode::Conflict, "{error}");
            error
        }
    }
}

// ---- The spec's acceptance case ----

#[test]
fn a_persons_undo_skips_an_agents_later_edit_to_another_property() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );
    world.later(5_000);
    world.write(
        &world.amber,
        "Resize the card",
        vec![patch(&ids.card, vec![("width", px(320.0))])],
    );

    world.undo(&world.maya).expect("Maya's undo goes through");

    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));
    assert_eq!(
        world.prop(&ids.card, "width"),
        Some(px(320.0)),
        "Amber's change stays"
    );
    assert_eq!(world.undo_count(MAYA), 0);
    assert_eq!(world.undo_count(AMBER), 1, "Amber's own step is untouched");
}

#[test]
fn a_persons_undo_stops_with_an_explanation_when_an_agent_changed_the_same_property_later() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Rename the card",
        vec![rename(&ids.card, "Plan card")],
    );
    world.later(5_000);
    world.write(
        &world.amber,
        "Rename the card",
        vec![rename(&ids.card, "Pricing card")],
    );

    let error = conflict(world.undo(&world.maya));
    assert!(error.message.contains("Amber Falcon"), "{}", error.message);
    assert!(error.message.contains("name"), "{}", error.message);
    assert!(
        error.message.contains("Rename the card"),
        "{}",
        error.message
    );
    assert_eq!(
        error.details.path.as_deref(),
        Some(format!("nodes.{}.name", ids.card).as_str())
    );
    assert!(error.details.next_action.is_some());
    assert_eq!(
        world.node(&ids.card).unwrap().name,
        "Pricing card",
        "Amber's name stays"
    );
    assert_eq!(
        world.undo_count(MAYA),
        1,
        "undo stops instead of skipping the step"
    );

    // The agent undoes its own rename; then Maya's undo goes through.
    world.undo(&world.amber).unwrap();
    assert_eq!(world.node(&ids.card).unwrap().name, "Plan card");
    world.undo(&world.maya).unwrap();
    assert_eq!(world.node(&ids.card).unwrap().name, "Card");
}

#[test]
fn the_next_undo_shows_its_author_and_whether_it_can_run() {
    let world = World::new();
    let ids = &world.ids;
    let first = world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );

    let targets = world.service.targets(&world.reader(), &ids.project, MAYA);
    let next = targets.next_undo.expect("a next undo");
    assert_eq!(next.operation_id, first.operation_id);
    assert_eq!(next.label.as_deref(), Some("Fill the card"));
    assert_eq!(next.actor.id, world.maya.id);
    assert!(next.undoable);
    assert!(targets.next_redo.is_none());

    world.later(5_000);
    world.write(
        &world.amber,
        "Recolor",
        vec![patch(&ids.card, vec![("fill", color("#ff0000"))])],
    );
    let next = world
        .service
        .targets(&world.reader(), &ids.project, MAYA)
        .next_undo
        .unwrap();
    assert!(!next.undoable);
    assert!(next.reason.unwrap().message.contains("Amber Falcon"));
}

// ---- Shapes of undo ----

#[test]
fn undoing_a_delete_brings_back_the_subtree_in_place() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Delete the card",
        vec![Op::DeleteNodes(DeleteNodes {
            node_ids: vec![ids.card.clone()],
        })],
    );
    assert!(world.node(&ids.card).is_none());
    assert!(world.node(&ids.title).is_none());

    world.undo(&world.maya).unwrap();

    assert_eq!(
        world.children(&ids.root),
        vec![ids.card.clone(), ids.sidebar.clone()]
    );
    assert_eq!(world.children(&ids.card), vec![ids.title.clone()]);
    let title = world.node(&ids.title).unwrap();
    assert!(!title.visible, "hidden layers come back hidden");
    assert_eq!(world.prop(&ids.title, "content"), Some(words("Billing")));
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));
}

#[test]
fn undoing_a_page_delete_brings_back_its_artboards_and_layers() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Delete the archive",
        vec![Op::DeletePage(DeletePage {
            page_id: ids.other_page.clone(),
        })],
    );
    assert!(world.writer.read(|doc| doc.page(&ids.other_page)).is_none());

    world.undo(&world.maya).unwrap();

    let page = world.writer.read(|doc| doc.page(&ids.other_page)).unwrap();
    assert_eq!(page.name, "Archive");
    let pages: Vec<PageId> = world
        .writer
        .read(|doc| doc.pages().into_iter().map(|p| p.id).collect());
    assert_eq!(pages, vec![ids.page.clone(), ids.other_page.clone()]);
    let board = world
        .writer
        .read(|doc| doc.artboard(&ids.other_board))
        .unwrap();
    assert_eq!(board.page_id, ids.other_page);
    assert_eq!((board.x, board.y), (200.0, 40.0));
    assert_eq!(
        world.prop(&ids.note, "content"),
        Some(words("Kept for later"))
    );
}

#[test]
fn undoing_an_insert_stops_when_someone_put_something_inside_it() {
    let world = World::new();
    let ids = &world.ids;
    world.write(&world.maya, "Add a frame", vec![insert_frame(ids, "Draft")]);
    let draft = world.children(&ids.root).last().cloned().unwrap();
    world.later(5_000);
    world.write(
        &world.amber,
        "Add a label",
        vec![Op::InsertNodes(InsertNodes {
            parent: Parent {
                artboard_id: ids.board.clone(),
                node_id: Some(draft.clone()),
            },
            position: Position::End,
            nodes: vec![text_node("Label")],
        })],
    );

    let error = conflict(world.undo(&world.maya));
    assert!(error.message.contains("Amber Falcon"), "{}", error.message);
    assert!(
        world.node(&draft).is_some(),
        "nothing of Amber's is deleted"
    );
}

#[test]
fn recording_a_write_reads_only_the_layers_it_names() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );
    world.write(
        &world.maya,
        "Move the title out",
        vec![Op::MoveNodes(MoveNodes {
            node_ids: vec![ids.title.clone()],
            parent: Parent {
                artboard_id: ids.board.clone(),
                node_id: Some(ids.root.clone()),
            },
            position: Position::Start,
        })],
    );
    world.write(
        &world.maya,
        "Add a frame",
        vec![insert_frame(ids, "Footer")],
    );
    assert_eq!(
        world.artboard_reads.load(Ordering::SeqCst),
        0,
        "no write read a whole artboard"
    );

    world.undo(&world.maya).unwrap();
    world.undo(&world.maya).unwrap();
    world.undo(&world.maya).unwrap();
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));
    assert_eq!(world.children(&ids.card), vec![ids.title.clone()]);
    assert_eq!(
        world.children(&ids.root),
        vec![ids.card.clone(), ids.sidebar.clone()]
    );
}

#[test]
fn undoing_a_move_to_another_artboard_brings_the_subtree_back() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Move the card to the other artboard",
        vec![Op::MoveNodes(MoveNodes {
            node_ids: vec![ids.card.clone()],
            parent: Parent {
                artboard_id: ids.other_board.clone(),
                node_id: None,
            },
            position: Position::End,
        })],
    );
    assert_eq!(world.node(&ids.title).unwrap().artboard_id, ids.other_board);

    world.undo(&world.maya).unwrap();

    assert_eq!(world.node(&ids.card).unwrap().artboard_id, ids.board);
    assert_eq!(world.node(&ids.title).unwrap().artboard_id, ids.board);
    assert_eq!(world.children(&ids.card), vec![ids.title.clone()]);
}

#[test]
fn undoing_a_move_puts_the_layer_back_at_its_old_index() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Move the title out",
        vec![Op::MoveNodes(MoveNodes {
            node_ids: vec![ids.title.clone()],
            parent: Parent {
                artboard_id: ids.board.clone(),
                node_id: Some(ids.root.clone()),
            },
            position: Position::Start,
        })],
    );
    assert_eq!(world.children(&ids.root)[0], ids.title);

    world.undo(&world.maya).unwrap();

    assert_eq!(
        world.children(&ids.root),
        vec![ids.card.clone(), ids.sidebar.clone()]
    );
    assert_eq!(world.children(&ids.card), vec![ids.title.clone()]);
}

#[test]
fn undo_unlocks_and_locks_again_around_a_layer_someone_locked() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );
    world.later(5_000);
    world.write(&world.amber, "Lock the card", vec![lock(&ids.card, true)]);

    world.undo(&world.maya).unwrap();

    let card = world.node(&ids.card).unwrap();
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));
    assert!(card.locked, "Amber's lock stays");
}

#[test]
fn undo_puts_back_a_tokens_value() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Round more",
        vec![Op::UpdateVariable(UpdateVariable {
            variable_id: ids.radius.clone(),
            name: None,
            css_name: None,
            description: None,
            values: BTreeMap::from([(ids.light.clone(), rem(1.0))]),
        })],
    );

    world.undo(&world.maya).unwrap();

    let radius = world.writer.read(|doc| doc.variable(&ids.radius)).unwrap();
    assert_eq!(radius.values.get(&ids.light), Some(&rem(0.5)));
}

// ---- Stacks ----

#[test]
fn redo_reapplies_and_a_new_write_clears_it() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );
    world.undo(&world.maya).unwrap();
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));

    world.redo(&world.maya).unwrap();
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#ffffff")));
    let (undo, redo) = world.service.steps(&ids.project, MAYA);
    assert_eq!(undo.len(), 1);
    assert_eq!(undo[0].kind, StepKind::Redo);
    assert!(redo.is_empty());

    world.undo(&world.maya).unwrap();
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));
    world.later(5_000);
    world.write(&world.maya, "Rename", vec![rename(&ids.card, "Plan")]);
    let error = world.redo(&world.maya).unwrap_err();
    assert_eq!(error.code, ErrorCode::NotFound);
}

#[test]
fn a_drag_is_one_undo_step() {
    let world = World::new();
    let ids = &world.ids;
    for width in [100.0, 110.0, 120.0, 130.0] {
        world.write(
            &world.maya,
            "Resize",
            vec![patch(&ids.card, vec![("width", px(width))])],
        );
        world.later(16);
    }
    assert_eq!(world.undo_count(MAYA), 1);

    world.undo(&world.maya).unwrap();
    assert_eq!(
        world.prop(&ids.card, "width"),
        None,
        "back to before the drag"
    );

    world.write(
        &world.maya,
        "Resize",
        vec![patch(&ids.card, vec![("width", px(200.0))])],
    );
    world.later(5_000);
    world.write(
        &world.maya,
        "Resize",
        vec![patch(&ids.card, vec![("width", px(300.0))])],
    );
    assert_eq!(world.undo_count(MAYA), 2, "a pause starts a new step");
}

#[test]
fn undo_steps_are_bounded() {
    let world = World::with_config(Config {
        max_steps: 3,
        ..Config::default()
    });
    let ids = &world.ids;
    for index in 0..5 {
        world.write(
            &world.maya,
            &format!("Rename {index}"),
            vec![rename(&ids.card, &format!("Card {index}"))],
        );
        world.later(5_000);
    }
    assert_eq!(world.undo_count(MAYA), 3);
    for _ in 0..3 {
        world.undo(&world.maya).unwrap();
    }
    assert_eq!(world.node(&ids.card).unwrap().name, "Card 1");
    assert_eq!(
        world.undo(&world.maya).unwrap_err().code,
        ErrorCode::NotFound
    );
}

#[test]
fn a_write_too_big_to_keep_explains_why_it_cant_be_undone() {
    let world = World::with_config(Config {
        max_step_records: 2,
        ..Config::default()
    });
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );
    world.later(5_000);
    world.write(
        &world.maya,
        "Add three frames",
        vec![
            insert_frame(ids, "One"),
            insert_frame(ids, "Two"),
            insert_frame(ids, "Three"),
        ],
    );

    let error = conflict(world.undo(&world.maya));
    assert!(
        error.message.contains("too many layers"),
        "{}",
        error.message
    );
    world.undo(&world.maya).unwrap();
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));
}

#[test]
fn the_oldest_steps_go_first_when_undo_keeps_too_much() {
    let world = World::with_config(Config {
        max_records: 2,
        ..Config::default()
    });
    let ids = &world.ids;
    world.write(&world.maya, "Rename the card", vec![rename(&ids.card, "A")]);
    world.later(5_000);
    world.write(
        &world.amber,
        "Rename the title",
        vec![rename(&ids.title, "B")],
    );
    world.later(5_000);
    world.write(
        &world.maya,
        "Rename the sidebar",
        vec![rename(&ids.sidebar, "C")],
    );

    assert_eq!(world.undo_count(MAYA), 1, "Maya's oldest step went first");
    assert_eq!(world.undo_count(AMBER), 1);
    world.undo(&world.maya).unwrap();
    assert_eq!(world.node(&ids.sidebar).unwrap().name, "Sidebar");
    assert_eq!(world.node(&ids.card).unwrap().name, "A");
}

#[test]
fn an_undo_replays_by_operation_id() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );
    let id = OperationId::generate();
    let first = world.undo_with(&world.maya, &id).unwrap();
    let again = world.undo_with(&world.maya, &id).unwrap();
    assert!(!first.replayed);
    assert!(again.replayed);
    assert_eq!(first.operation_id, again.operation_id);
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));
}

#[test]
fn library_structure_changes_explain_why_they_cant_be_undone() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );
    world.later(5_000);
    world.write(
        &world.maya,
        "Rename the theme",
        vec![Op::UpdateCollection(UpdateCollection {
            collection_id: ids.theme.clone(),
            name: Some("Brand".into()),
            default_mode_id: None,
        })],
    );

    let error = conflict(world.undo(&world.maya));
    assert!(error.message.contains("checkpoint"), "{}", error.message);
    // The refused step is dropped, so the next undo goes further back.
    world.undo(&world.maya).unwrap();
    assert_eq!(world.prop(&ids.card, "fill"), Some(color("#111111")));
}

#[test]
fn a_restored_checkpoint_clears_undo() {
    let world = World::new();
    let ids = &world.ids;
    world.write(
        &world.maya,
        "Fill the card",
        vec![patch(&ids.card, vec![("fill", color("#ffffff"))])],
    );
    world.writer.with_store_mut(|doc| doc.advance_generation());

    let error = conflict(world.undo(&world.maya));
    assert!(error.message.contains("checkpoint"), "{}", error.message);
    assert_eq!(world.undo_count(MAYA), 0);
}

#[test]
fn a_failed_write_records_nothing() {
    let world = World::new();
    let ids = &world.ids;
    let error = world
        .try_write(
            &world.maya,
            "Bad",
            vec![patch(&ids.card, vec![("fill", px(4.0))])],
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::TypeMismatch);
    assert_eq!(world.undo_count(MAYA), 0);
}

fn text_node(name: &str) -> NewNode {
    NewNode {
        id: None,
        parent_id: None,
        kind: NodeKind::Text,
        name: name.into(),
        props: BTreeMap::from([(PropKey::new("content"), words(name))]),
        instance: None,
        slot: None,
        interactions: Vec::new(),
    }
}

fn insert_frame(ids: &Ids, name: &str) -> Op {
    Op::InsertNodes(InsertNodes {
        parent: Parent {
            artboard_id: ids.board.clone(),
            node_id: Some(ids.root.clone()),
        },
        position: Position::End,
        nodes: vec![NewNode {
            id: None,
            parent_id: None,
            kind: NodeKind::Frame,
            name: name.into(),
            props: BTreeMap::new(),
            instance: None,
            slot: None,
            interactions: Vec::new(),
        }],
    })
}

// ---- Prototypes ----

mod prototypes {
    use super::*;
    use delight_protocol::{
        Action, DeleteArtboard, Flow, Interaction, Navigate, TargetNode, Trigger, UpdateArtboard,
    };

    fn click(action: Action) -> Interaction {
        Interaction {
            trigger: Trigger::Click,
            action,
            intent: None,
        }
    }

    fn go_to(screen: &ArtboardId) -> Interaction {
        click(Action::Navigate(Navigate {
            artboard_id: screen.clone(),
            transition: None,
        }))
    }

    fn show(layer: &NodeId) -> Interaction {
        click(Action::Show(TargetNode {
            node_id: layer.clone(),
        }))
    }

    fn set_interactions(id: &NodeId, interactions: Vec<Interaction>) -> Op {
        Op::PatchNode(PatchNode {
            node_id: id.clone(),
            name: None,
            visible: None,
            locked: None,
            set: BTreeMap::new(),
            unset: Vec::new(),
            interactions: Some(interactions),
        })
    }

    fn set_flow(board: &ArtboardId, flow: Option<Flow>, remove_flow: bool) -> Op {
        Op::UpdateArtboard(UpdateArtboard {
            artboard_id: board.clone(),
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
    }

    fn interactions(world: &World, id: &NodeId) -> Vec<Interaction> {
        world.node(id).unwrap().interactions
    }

    fn flow(world: &World, board: &ArtboardId) -> Option<Flow> {
        world.writer.read(|doc| doc.artboard(board).unwrap().flow)
    }

    #[test]
    fn undo_and_redo_put_interactions_back() {
        let world = World::new();
        let ids = &world.ids;
        let links = vec![show(&ids.title), go_to(&ids.other_board)];
        world.write(
            &world.maya,
            "Link the card",
            vec![set_interactions(&ids.card, links.clone())],
        );
        assert_eq!(interactions(&world, &ids.card), links);

        world.undo(&world.maya).unwrap();
        assert!(interactions(&world, &ids.card).is_empty());
        world.redo(&world.maya).unwrap();
        assert_eq!(interactions(&world, &ids.card), links);

        // A deleted layer comes back with its links, including one to a
        // layer that comes back with it.
        world.write(
            &world.maya,
            "Delete the card",
            vec![Op::DeleteNodes(DeleteNodes {
                node_ids: vec![ids.card.clone()],
            })],
        );
        world.undo(&world.maya).unwrap();
        assert_eq!(interactions(&world, &ids.card), links);
    }

    #[test]
    fn a_link_to_a_screen_deleted_since_stays_out() {
        let world = World::new();
        let ids = &world.ids;
        world.write(
            &world.maya,
            "Link the card",
            vec![set_interactions(
                &ids.card,
                vec![go_to(&ids.other_board), show(&ids.sidebar)],
            )],
        );
        world.write(
            &world.maya,
            "Delete the card",
            vec![Op::DeleteNodes(DeleteNodes {
                node_ids: vec![ids.card.clone()],
            })],
        );
        world.write(
            &world.amber,
            "Clear the archive",
            vec![Op::DeletePage(DeletePage {
                page_id: ids.other_page.clone(),
            })],
        );

        world.undo(&world.maya).unwrap();
        assert_eq!(interactions(&world, &ids.card), vec![show(&ids.sidebar)]);
    }

    #[test]
    fn someone_elses_later_link_change_stops_undo() {
        let world = World::new();
        let ids = &world.ids;
        world.write(
            &world.maya,
            "Link the card",
            vec![set_interactions(&ids.card, vec![show(&ids.title)])],
        );
        world.later(60_000);
        world.write(
            &world.amber,
            "Relink the card",
            vec![set_interactions(&ids.card, vec![show(&ids.sidebar)])],
        );
        let error = conflict(world.undo(&world.maya));
        assert!(error.message.contains("Amber Falcon"), "{error}");
        assert_eq!(interactions(&world, &ids.card), vec![show(&ids.sidebar)]);
    }

    #[test]
    fn a_set_its_component_no_longer_takes_stays_out() {
        use delight_protocol::{
            ComponentDefinition, CreateComponent, InstanceData, ScalarValue, SetValue,
            UpdateComponent,
        };
        let world = World::new();
        let ids = &world.ids;
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../protocol/fixtures/component-button.json"
        ))
        .unwrap();
        let mut button: ComponentDefinition =
            serde_json::from_value(fixture["value"].clone()).unwrap();
        button.specimen_artboard_id = None;
        world.write(
            &world.amber,
            "Add the button",
            vec![Op::CreateComponent(CreateComponent {
                definition: Box::new(button.clone()),
            })],
        );
        let id = NodeId::generate();
        let set = click(Action::Set(SetValue {
            node_id: None,
            name: "size".into(),
            value: ScalarValue::String("lg".into()),
        }));
        world.write(
            &world.maya,
            "Add a button",
            vec![Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: ids.board.clone(),
                    node_id: None,
                },
                position: Position::End,
                nodes: vec![NewNode {
                    id: Some(id.clone()),
                    parent_id: None,
                    kind: NodeKind::Instance,
                    name: "Buy".into(),
                    props: BTreeMap::new(),
                    instance: Some(InstanceData {
                        component_id: button.id.clone(),
                        variants: BTreeMap::new(),
                        props: BTreeMap::from([(
                            "label".to_owned(),
                            ScalarValue::String("Buy".into()),
                        )]),
                    }),
                    slot: None,
                    interactions: vec![set.clone(), show(&ids.title)],
                }],
            })],
        );
        world.write(
            &world.maya,
            "Delete the button",
            vec![Op::DeleteNodes(DeleteNodes {
                node_ids: vec![id.clone()],
            })],
        );
        // The axis `size` becomes `scale`, so `set size` no longer fits.
        let mut renamed = button.clone();
        for axis in &mut renamed.variants {
            if axis.name == "size" {
                axis.name = "scale".into();
            }
        }
        world.write(
            &world.amber,
            "Rename size",
            vec![Op::UpdateComponent(UpdateComponent {
                definition: Box::new(renamed),
                migration: None,
            })],
        );

        world.undo(&world.maya).unwrap();
        assert_eq!(interactions(&world, &id), vec![show(&ids.title)]);
    }

    #[test]
    fn undo_puts_a_flow_back() {
        let world = World::new();
        let ids = &world.ids;
        let checkout = Flow {
            name: "Checkout".into(),
            description: String::new(),
        };
        world.write(
            &world.maya,
            "Start the checkout flow",
            vec![set_flow(&ids.board, Some(checkout.clone()), false)],
        );
        world.undo(&world.maya).unwrap();
        assert_eq!(flow(&world, &ids.board), None);
        world.redo(&world.maya).unwrap();
        assert_eq!(flow(&world, &ids.board), Some(checkout.clone()));

        world.write(
            &world.maya,
            "End the flow",
            vec![set_flow(&ids.board, None, true)],
        );
        world.undo(&world.maya).unwrap();
        assert_eq!(flow(&world, &ids.board), Some(checkout.clone()));

        world.write(
            &world.maya,
            "Delete the desktop",
            vec![Op::DeleteArtboard(DeleteArtboard {
                artboard_id: ids.board.clone(),
            })],
        );
        world.undo(&world.maya).unwrap();
        assert_eq!(flow(&world, &ids.board), Some(checkout));
    }
}
