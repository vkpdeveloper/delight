//! The prototype as agents read it: `read` with format `prototype`, and the
//! flows `context` lists.

use super::reads::Tree;
use super::{Handled, McpTools, answer};
use crate::backend::Backend;
use crate::util::not_found;
use delight_protocol::mcp::{
    FlowSummary, PrototypeLink, PrototypeMap, PrototypeScreen, ReadOutput,
};
use delight_protocol::{
    Action, Artboard, ArtboardId, Library, Node, NodeId, NodeKind, PageId, ProjectId, PropKey,
    PropValue, ProtocolError, PrototypeNames, describe,
};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Most screens one prototype read returns.
pub(crate) const MAX_PROTOTYPE_SCREENS: usize = 50;

/// One screen with its layers in layer order.
struct Screen {
    artboard: Artboard,
    nodes: Vec<Node>,
}

/// Where a read starts.
pub(crate) enum PrototypeStart {
    /// One screen and everything it reaches.
    Screen(ArtboardId),
    /// One page's screens and where they lead.
    Page(PageId),
    /// Every flow, or the first page when there are none.
    Flows,
}

/// Screens loaded during one call, each read at most once.
struct Walk<'t, B: Backend> {
    backend: &'t B,
    project: &'t ProjectId,
    /// Every artboard in the project, in page then artboard order.
    artboards: Vec<Artboard>,
    by_id: BTreeMap<ArtboardId, usize>,
    screens: BTreeMap<ArtboardId, Screen>,
}

impl<'t, B: Backend> Walk<'t, B> {
    fn new(backend: &'t B, project: &'t ProjectId) -> Result<Self, ProtocolError> {
        let artboards = backend.artboards(project, None)?;
        let by_id = artboards
            .iter()
            .enumerate()
            .map(|(index, artboard)| (artboard.id.clone(), index))
            .collect();
        Ok(Self {
            backend,
            project,
            artboards,
            by_id,
            screens: BTreeMap::new(),
        })
    }

    fn artboard(&self, id: &ArtboardId) -> Option<&Artboard> {
        self.by_id.get(id).map(|index| &self.artboards[*index])
    }

    /// Loads a screen's layers, once.
    fn load(&mut self, id: &ArtboardId) -> Result<Option<&Screen>, ProtocolError> {
        if !self.screens.contains_key(id) {
            let Some(artboard) = self.artboard(id).cloned() else {
                return Ok(None);
            };
            let tree = Tree::new(self.backend.nodes(self.project, id)?);
            let (walked, _) = tree.walk(&tree.roots(), u32::MAX);
            let nodes = walked.into_iter().map(|(_, node)| node.clone()).collect();
            self.screens.insert(id.clone(), Screen { artboard, nodes });
        }
        Ok(self.screens.get(id))
    }

    /// The screens a screen's interactions show, in layer order, once
    /// each. Screens that no longer exist are left out.
    fn destinations(&mut self, id: &ArtboardId) -> Result<Vec<ArtboardId>, ProtocolError> {
        let Some(screen) = self.load(id)? else {
            return Ok(Vec::new());
        };
        let mut seen = BTreeSet::new();
        let mut out = Vec::new();
        for node in &screen.nodes {
            for interaction in &node.interactions {
                if let Some(target) = interaction.artboard()
                    && seen.insert(target.clone())
                {
                    out.push(target.clone());
                }
            }
        }
        out.retain(|target| self.by_id.contains_key(target));
        Ok(out)
    }

    /// Screens reachable from `starts`, breadth first, at most `cap`;
    /// whether more were left out.
    fn reach(
        &mut self,
        starts: &[ArtboardId],
        cap: usize,
    ) -> Result<(Vec<ArtboardId>, bool), ProtocolError> {
        let mut order = Vec::new();
        let mut seen = BTreeSet::new();
        let mut queue: VecDeque<ArtboardId> = VecDeque::new();
        for start in starts {
            if self.by_id.contains_key(start) && seen.insert(start.clone()) {
                queue.push_back(start.clone());
            }
        }
        let mut truncated = false;
        while let Some(id) = queue.pop_front() {
            if order.len() == cap {
                truncated = true;
                break;
            }
            for next in self.destinations(&id)? {
                if seen.insert(next.clone()) {
                    queue.push_back(next);
                }
            }
            order.push(id);
        }
        Ok((order, truncated))
    }

    /// Every flow in page and artboard order, with how many screens it
    /// reaches (at most the read cap).
    fn flows(&mut self) -> Result<Vec<FlowSummary>, ProtocolError> {
        let starts: Vec<(ArtboardId, delight_protocol::Flow)> = self
            .artboards
            .iter()
            .filter_map(|artboard| {
                artboard
                    .flow
                    .clone()
                    .map(|flow| (artboard.id.clone(), flow))
            })
            .collect();
        let mut out = Vec::with_capacity(starts.len());
        for (id, flow) in starts {
            let (reached, _) = self.reach(std::slice::from_ref(&id), MAX_PROTOTYPE_SCREENS)?;
            out.push(FlowSummary {
                artboard_id: id,
                name: flow.name,
                description: flow.description,
                screen_count: reached.len() as u32,
            });
        }
        Ok(out)
    }
}

/// Names for the sentences: screens from the project, layers from the
/// screens read and the lookups made for the rest.
struct Names<'w> {
    artboards: BTreeMap<&'w ArtboardId, &'w str>,
    layers: BTreeMap<NodeId, Option<String>>,
}

impl PrototypeNames for Names<'_> {
    fn screen(&self, id: &ArtboardId) -> Option<String> {
        self.artboards.get(id).map(|name| (*name).to_owned())
    }

    fn layer(&self, id: &NodeId) -> Option<String> {
        self.layers.get(id).cloned().flatten()
    }
}

/// The element a layer is, as a coding agent would write it: the
/// component's name, or the tag.
fn element(node: &Node, library: &Library) -> String {
    if let Some(instance) = &node.instance {
        return library
            .components
            .iter()
            .find(|component| component.id == instance.component_id)
            .map_or_else(|| "Instance".to_owned(), |component| component.name.clone());
    }
    let tag = match node.props.get(&PropKey::new("tag")) {
        Some(PropValue::String(tag)) => Some(tag.value.clone()),
        _ => None,
    };
    match node.kind {
        NodeKind::Image => "img".to_owned(),
        NodeKind::Text => tag.unwrap_or_else(|| "p".to_owned()),
        _ => tag.unwrap_or_else(|| "div".to_owned()),
    }
}

impl<B: Backend> McpTools<B> {
    /// The flows `context` lists.
    pub(crate) fn flow_summaries(
        &self,
        project: &ProjectId,
    ) -> Result<Vec<FlowSummary>, ProtocolError> {
        Walk::new(&self.backend, project)?.flows()
    }

    /// `read` with format `prototype`.
    pub(crate) fn read_prototype(
        &self,
        start: PrototypeStart,
        mut output: ReadOutput,
        project_name: &str,
    ) -> Handled {
        let project = output.project_id.clone();
        let mut walk = Walk::new(&self.backend, &project)?;
        let flows = walk.flows()?;
        let (order, truncated, from) = match &start {
            PrototypeStart::Screen(id) => {
                if walk.artboard(id).is_none() {
                    return Err(not_found("artboard", id.as_str()));
                }
                let (order, truncated) =
                    walk.reach(std::slice::from_ref(id), MAX_PROTOTYPE_SCREENS)?;
                let name = walk.artboard(id).map_or("", |a| a.name.as_str()).to_owned();
                (order, truncated, format!("from `{name}`"))
            }
            PrototypeStart::Page(page) => {
                let pages = self.backend.pages(&project)?;
                let Some(found) = pages.iter().find(|candidate| candidate.id == *page) else {
                    return Err(not_found("page", page.as_str()));
                };
                let label = format!("on page `{}`", found.name);
                let (order, truncated) = page_screens(&mut walk, page)?;
                (order, truncated, label)
            }
            PrototypeStart::Flows if !flows.is_empty() => {
                let starts: Vec<ArtboardId> =
                    flows.iter().map(|flow| flow.artboard_id.clone()).collect();
                let (order, truncated) = walk.reach(&starts, MAX_PROTOTYPE_SCREENS)?;
                (order, truncated, format!("in {} flow(s)", flows.len()))
            }
            PrototypeStart::Flows => {
                let first = self.backend.pages(&project)?.into_iter().next();
                match first {
                    None => (Vec::new(), false, "with no pages".to_owned()),
                    Some(page) => {
                        let label = format!("on page `{}` (no flows yet)", page.name);
                        let (order, truncated) = page_screens(&mut walk, &page.id)?;
                        (order, truncated, label)
                    }
                }
            }
        };

        for id in &order {
            walk.load(id)?;
        }
        let library = self.backend.library(&project)?;

        // Names for every layer an interaction names: from the screens
        // read, else looked up.
        let mut layers: BTreeMap<NodeId, Option<String>> = BTreeMap::new();
        for screen in walk.screens.values() {
            for node in &screen.nodes {
                layers.insert(node.id.clone(), Some(node.name.clone()));
            }
        }
        let mut wanted = BTreeSet::new();
        for id in &order {
            if let Some(screen) = walk.screens.get(id) {
                for node in &screen.nodes {
                    for interaction in &node.interactions {
                        if let Some(target) = interaction.node()
                            && !layers.contains_key(target)
                        {
                            wanted.insert(target.clone());
                        }
                    }
                }
            }
        }
        for id in wanted {
            let name = self.backend.node(&project, &id)?.map(|node| node.name);
            layers.insert(id, name);
        }
        let names = Names {
            artboards: walk
                .artboards
                .iter()
                .map(|artboard| (&artboard.id, artboard.name.as_str()))
                .collect(),
            layers,
        };

        let included: BTreeSet<&ArtboardId> = order.iter().collect();
        let mut reached_from: BTreeMap<ArtboardId, Vec<ArtboardId>> = BTreeMap::new();
        let mut overlays: BTreeSet<ArtboardId> = BTreeSet::new();
        let mut screens = Vec::with_capacity(order.len());
        let mut link_count = 0usize;
        let mut broken_count = 0usize;
        for id in &order {
            let Some(screen) = walk.screens.get(id) else {
                continue;
            };
            let mut links = Vec::new();
            for node in &screen.nodes {
                for interaction in &node.interactions {
                    let broken = interaction
                        .artboard()
                        .is_some_and(|target| names.screen(target).is_none())
                        || interaction
                            .node()
                            .is_some_and(|target| names.layer(target).is_none());
                    if let Some(target) = interaction.artboard()
                        && included.contains(target)
                    {
                        let sources = reached_from.entry(target.clone()).or_default();
                        if !sources.contains(id) && target != id {
                            sources.push(id.clone());
                        }
                        if matches!(
                            interaction.action,
                            Action::OpenOverlay(_) | Action::SwapOverlay(_)
                        ) {
                            overlays.insert(target.clone());
                        }
                    }
                    link_count += 1;
                    broken_count += usize::from(broken);
                    links.push(PrototypeLink {
                        node_id: node.id.clone(),
                        node_name: node.name.clone(),
                        element: element(node, &library),
                        interaction: interaction.clone(),
                        summary: describe(interaction, &node.name, &names),
                        broken,
                    });
                }
            }
            let artboard = &screen.artboard;
            screens.push(PrototypeScreen {
                artboard_id: artboard.id.clone(),
                name: artboard.name.clone(),
                page_id: artboard.page_id.clone(),
                width: artboard.width,
                height: artboard.height,
                flow: artboard.flow.clone(),
                overlay: false,
                reached_from: Vec::new(),
                links,
            });
        }
        for screen in &mut screens {
            screen.overlay = overlays.contains(&screen.artboard_id);
            if let Some(sources) = reached_from.remove(&screen.artboard_id) {
                screen.reached_from = sources;
            }
        }

        let screen_count = screens.len();
        let mut summary = format!(
            "{project_name} prototype {from}: {} flow(s), {screen_count} screen(s), {link_count} \
             interaction(s)",
            flows.len()
        );
        if broken_count > 0 {
            summary.push_str(&format!(
                ", {broken_count} broken (they name a screen or layer that no longer exists)"
            ));
        }
        summary.push('.');
        if truncated {
            summary.push_str(&format!(
                " Only the first {MAX_PROTOTYPE_SCREENS} screens are listed; read from one of the \
                 last screens to see further."
            ));
        }
        if link_count == 0 {
            summary.push_str(
                " No interactions yet: add `<Interaction on=\"click\" navigate=\"ab_…\" />` inside \
                 a layer to link screens.",
            );
        }
        output.prototype = Some(PrototypeMap {
            flows,
            screens,
            truncated,
        });
        output.truncated = truncated;
        answer(&output, summary)
    }
}

/// A page's screens, then the screens they lead to directly.
fn page_screens<B: Backend>(
    walk: &mut Walk<'_, B>,
    page: &PageId,
) -> Result<(Vec<ArtboardId>, bool), ProtocolError> {
    let on_page: Vec<ArtboardId> = walk
        .artboards
        .iter()
        .filter(|artboard| artboard.page_id == *page)
        .map(|artboard| artboard.id.clone())
        .collect();
    let mut order: Vec<ArtboardId> = Vec::new();
    let mut seen = BTreeSet::new();
    let mut truncated = false;
    for id in &on_page {
        if order.len() == MAX_PROTOTYPE_SCREENS {
            truncated = true;
            break;
        }
        seen.insert(id.clone());
        order.push(id.clone());
    }
    let page_count = order.len();
    for index in 0..page_count {
        let id = order[index].clone();
        for next in walk.destinations(&id)? {
            if seen.insert(next.clone()) {
                if order.len() == MAX_PROTOTYPE_SCREENS {
                    truncated = true;
                    break;
                }
                order.push(next);
            }
        }
    }
    Ok((order, truncated))
}
