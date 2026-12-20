//! TSX for the engine: W1-04 parses and prints the markup, W1-05 maps its
//! classes to properties and back with the project's theme.

use delight_engine::{DocumentRead, Tsx, TsxDraft, TsxInteraction, outline_markup};
use delight_protocol::{
    CollectionId, Library, ModeId, Node, NodeId, PropKey, PropValue, ProtocolError, StringValue,
};
use delight_tailwind::{PropMap, Theme, classes_to_props, props_to_classes};
use delight_tsx::{Catalog, MarkupSource, NodeDraft, Tree};
use std::collections::BTreeMap;

/// Properties that are markup, not style: they never become classes.
const MARKUP_PROPS: [&str; 5] = ["tag", "content", "alt", "ariaLabel", "assetId"];

/// The theme of a library in each collection's default mode.
pub fn theme_for(library: &Library) -> Theme {
    let modes: BTreeMap<CollectionId, ModeId> = library
        .collections
        .iter()
        .map(|collection| (collection.id.clone(), collection.default_mode_id.clone()))
        .collect();
    Theme::from_library(library, &modes)
}

fn library_of(view: &dyn DocumentRead) -> Library {
    Library {
        revision: view.project().library_revision,
        collections: view.collections(),
        variables: view.variables(),
        components: view.components(),
        assets: view.assets(),
    }
}

fn string(value: &str) -> PropValue {
    PropValue::String(StringValue {
        value: value.to_owned(),
    })
}

fn to_draft(draft: NodeDraft, theme: &Theme) -> Result<TsxDraft, ProtocolError> {
    let name = draft.layer_name();
    let mut props: PropMap = match draft.class_name.as_deref() {
        Some(classes) if !classes.trim().is_empty() => classes_to_props(classes, theme)?,
        _ => PropMap::new(),
    };
    if let Some(tag) = &draft.tag {
        props.insert(PropKey::new("tag"), string(tag));
    }
    if let Some(text) = &draft.text {
        props.insert(PropKey::new("content"), string(text));
    }
    for (key, value) in &draft.attributes {
        props.insert(PropKey::new(key.as_str()), string(value));
    }
    if let Some(asset) = &draft.asset_id {
        props.insert(PropKey::new("assetId"), string(asset.as_str()));
    }
    let children = draft
        .children
        .into_iter()
        .map(|child| to_draft(child, theme))
        .collect::<Result<Vec<_>, _>>()?;
    let interactions = draft
        .interactions
        .into_iter()
        .map(|interaction| TsxInteraction {
            interaction: interaction.interaction,
            screen_name: interaction.screen_name,
            line: interaction.location.line,
            column: interaction.location.column,
        })
        .collect();
    Ok(TsxDraft {
        id: draft.id,
        kind: draft.kind,
        name,
        props,
        instance: draft.instance,
        slot: draft.slot,
        children,
        interactions,
    })
}

/// Class names printed from a node's style properties with the theme.
pub struct ThemeMarkup<'a> {
    pub theme: &'a Theme,
}

impl MarkupSource for ThemeMarkup<'_> {
    fn class_name(&self, node: &Node) -> Option<String> {
        let style: PropMap = node
            .props
            .iter()
            .filter(|(key, _)| !MARKUP_PROPS.contains(&key.0.as_str()))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        if style.is_empty() {
            return None;
        }
        let classes = props_to_classes(&style, self.theme, None).classes;
        (!classes.trim().is_empty()).then_some(classes)
    }
}

/// Prints `roots` of an artboard's `nodes` as TSX, down to `depth` levels.
pub fn print_markup(
    library: &Library,
    nodes: &[Node],
    roots: &[NodeId],
    depth: u32,
) -> Result<String, ProtocolError> {
    let theme = theme_for(library);
    let catalog = Catalog::from_library(library);
    let tree = Tree::new(nodes);
    let roots: Vec<NodeId> = if roots.is_empty() {
        tree.roots()
    } else {
        roots.to_vec()
    };
    delight_tsx::read(
        &tree,
        &roots,
        depth,
        &catalog,
        &ThemeMarkup { theme: &theme },
    )
    .map(|printed| printed.tsx)
}

/// The engine's TSX compiler and printer.
#[derive(Clone, Copy, Debug, Default)]
pub struct RuntimeTsx;

impl Tsx for RuntimeTsx {
    fn compile(
        &self,
        source: &str,
        view: &dyn DocumentRead,
    ) -> Result<Vec<TsxDraft>, ProtocolError> {
        let library = library_of(view);
        let catalog = Catalog::from_library(&library);
        let theme = theme_for(&library);
        delight_tsx::parse(source, &catalog)?
            .into_iter()
            .map(|draft| to_draft(draft, &theme))
            .collect()
    }

    fn print(&self, view: &dyn DocumentRead, root: &NodeId, depth: u32) -> String {
        let Some(node) = view.node(root) else {
            return outline_markup(view, root, depth);
        };
        let mut nodes = Vec::new();
        collect(view, &node.artboard_id, node.clone(), depth, &mut nodes);
        print_markup(&library_of(view), &nodes, std::slice::from_ref(root), depth)
            .unwrap_or_else(|_| outline_markup(view, root, depth))
    }
}

fn collect(
    view: &dyn DocumentRead,
    artboard: &delight_protocol::ArtboardId,
    node: Node,
    depth: u32,
    out: &mut Vec<Node>,
) {
    let id = node.id.clone();
    out.push(node);
    if depth == 0 {
        return;
    }
    for child in view.children(artboard, Some(&id)) {
        collect(view, artboard, child, depth - 1, out);
    }
}
