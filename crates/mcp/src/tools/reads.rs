//! `project`, `context`, `selection`, `find` and `read`.

use super::prototype::PrototypeStart;
use super::{Handled, McpTools, answer, kind_name};
use crate::backend::{Availability, Backend};
use crate::identity::{AgentSession, assign_identity, validate_declaration};
use crate::paging::{limit, paginate};
use crate::util::{invalid_request, missing, not_found, truncate_chars};
use delight_protocol::mcp::{
    ArtboardSummary, ContextInput, ContextOutput, FindInput, FindKind, FindOutput, FindResult,
    OutlineEntry, PageOutline, ProjectAction, ProjectInput, ProjectOutput, ReadFormat, ReadInput,
    ReadOutput, ResolvedLink, SelectionInput, SelectionOutput,
};
use delight_protocol::{
    Artboard, ArtboardId, DesignLink, Node, NodeId, PageId, ProjectId, PropKey, PropValue,
    ProtocolError,
};
use std::collections::BTreeMap;

/// Artboards listed per page in `context` and `canvas` before the rest are
/// left to `find` and `read`.
const ARTBOARDS_PER_PAGE: usize = 100;
/// Pages per `context` answer.
const CONTEXT_PAGES: usize = 50;
/// Components in `context`, the most used first.
const CONTEXT_COMPONENTS: usize = 12;
/// The default and largest `read` depth.
const READ_DEPTH: u32 = 3;
const READ_MAX_DEPTH: u32 = 10;
/// TSX above this size is printed again with less depth.
const READ_TSX_BUDGET: usize = 48 * 1024;
const READ_NODES_PAGE: usize = 200;
const READ_OUTLINE_PAGE: usize = 500;

/// Nodes of one artboard, indexed for tree walks.
pub(crate) struct Tree {
    pub nodes: BTreeMap<NodeId, Node>,
    pub children: BTreeMap<Option<NodeId>, Vec<NodeId>>,
}

impl Tree {
    pub fn new(nodes: Vec<Node>) -> Self {
        let mut sorted = nodes;
        sorted.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        let mut children: BTreeMap<Option<NodeId>, Vec<NodeId>> = BTreeMap::new();
        for node in &sorted {
            children
                .entry(node.parent_id.clone())
                .or_default()
                .push(node.id.clone());
        }
        Self {
            nodes: sorted
                .into_iter()
                .map(|node| (node.id.clone(), node))
                .collect(),
            children,
        }
    }

    pub fn roots(&self) -> Vec<NodeId> {
        self.children.get(&None).cloned().unwrap_or_default()
    }

    pub fn children_of(&self, id: &NodeId) -> &[NodeId] {
        self.children
            .get(&Some(id.clone()))
            .map(Vec::as_slice)
            .unwrap_or_default()
    }

    /// Nodes under `roots` down to `depth` levels (roots are level 1), in
    /// tree order, with their level; and whether anything deeper was left
    /// out.
    pub fn walk(&self, roots: &[NodeId], depth: u32) -> (Vec<(u32, &Node)>, bool) {
        let mut out = Vec::new();
        let mut truncated = false;
        let mut stack: Vec<(u32, &NodeId)> = roots.iter().rev().map(|id| (1, id)).collect();
        while let Some((level, id)) = stack.pop() {
            let Some(node) = self.nodes.get(id) else {
                continue;
            };
            out.push((level, node));
            let children = self.children_of(id);
            if level >= depth {
                truncated |= !children.is_empty();
                continue;
            }
            stack.extend(children.iter().rev().map(|child| (level + 1, child)));
        }
        (out, truncated)
    }
}

fn artboard_summary(artboard: &Artboard) -> ArtboardSummary {
    ArtboardSummary {
        id: artboard.id.clone(),
        name: artboard.name.clone(),
        width: artboard.width,
        height: artboard.height,
        revision: artboard.revision,
        modes: artboard.modes.clone(),
        flow: artboard.flow.clone(),
    }
}

fn node_link(
    project: &ProjectId,
    page: &PageId,
    artboard: &ArtboardId,
    node: Option<&NodeId>,
) -> String {
    DesignLink {
        project_id: project.clone(),
        page_id: Some(page.clone()),
        artboard_id: Some(artboard.clone()),
        node_ids: node.cloned().into_iter().collect(),
        checkpoint_id: None,
    }
    .to_path()
}

fn text_of(node: &Node) -> Option<&str> {
    match node.props.get(&PropKey::new("content")) {
        Some(PropValue::String(text)) => Some(text.value.as_str()),
        _ => None,
    }
}

impl<B: Backend> McpTools<B> {
    /// Page outlines, all pages or one, with up to 100 artboards each.
    pub(crate) fn page_outlines(
        &self,
        project: &ProjectId,
        only: Option<&PageId>,
    ) -> Result<Vec<PageOutline>, ProtocolError> {
        let pages = self.backend.pages(project)?;
        if let Some(page) =
            only.filter(|page| !pages.iter().any(|candidate| candidate.id == **page))
        {
            return Err(not_found("page", page.as_str()));
        }
        let artboards = self.backend.artboards(project, only)?;
        Ok(pages
            .into_iter()
            .filter(|page| only.is_none_or(|only| page.id == *only))
            .map(|page| {
                let artboards = artboards
                    .iter()
                    .filter(|artboard| artboard.page_id == page.id)
                    .take(ARTBOARDS_PER_PAGE)
                    .map(artboard_summary)
                    .collect();
                PageOutline { page, artboards }
            })
            .collect())
    }

    pub(crate) fn project(&self, input: ProjectInput, session: &mut AgentSession) -> Handled {
        let project_id = || {
            input.project_id.clone().ok_or_else(|| {
                missing(
                    "projectId",
                    "Name the project; `project` action `list` shows them.",
                )
            })
        };
        let name = || {
            input
                .name
                .as_deref()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(|name| truncate_chars(name, 120))
                .ok_or_else(|| missing("name", "Give the project a name."))
        };
        let projects = match input.action {
            ProjectAction::List => self.backend.list_projects()?,
            ProjectAction::Open => {
                let file_name = input.file_name.as_deref().ok_or_else(|| {
                    missing("fileName", "Name the .delight file; `list` shows them.")
                })?;
                vec![self.backend.open_project(file_name)?]
            }
            ProjectAction::Create => {
                let name = name()?;
                vec![self.backend.create_project(&name, input.starter, None)?]
            }
            ProjectAction::Rename => {
                let project = project_id()?;
                let name = name()?;
                let actor = session.actor(&project).cloned();
                vec![
                    self.backend
                        .rename_project(&project, &name, actor.as_ref())?,
                ]
            }
            ProjectAction::Duplicate => {
                let project = project_id()?;
                let actor = session.actor(&project).cloned();
                vec![self.backend.duplicate_project(
                    &project,
                    input.name.as_deref(),
                    actor.as_ref(),
                )?]
            }
            ProjectAction::ExportCopy => {
                let project = project_id()?;
                vec![
                    self.backend
                        .export_project_copy(&project, input.name.as_deref())?,
                ]
            }
            ProjectAction::Close => vec![self.backend.close_project(&project_id()?)?],
        };
        let summary = match projects.as_slice() {
            [one] if input.action != ProjectAction::List => format!(
                "{} ({}), {}. Link: {}",
                one.project.name,
                one.file_name,
                if input.action == ProjectAction::Close {
                    "closed"
                } else {
                    "ready"
                },
                one.link
            ),
            _ => format!("{} project(s).", projects.len()),
        };
        answer(&ProjectOutput { projects }, summary)
    }

    pub(crate) fn context(&self, input: ContextInput, session: &mut AgentSession) -> Handled {
        let declaration = validate_declaration(&input.agent)?;
        let project = self.backend.project(&input.project_id)?;
        let previous = session.actor(&project.id).cloned();
        let actor = self
            .backend
            .claim_agent(&project.id, previous.as_ref(), &|others| {
                assign_identity(
                    &declaration,
                    session.session_id(),
                    session.client(),
                    previous.as_ref(),
                    others,
                )
            })?;
        session.declare(declaration, project.id.clone(), actor.clone());

        let outlines = self.page_outlines(&project.id, input.page_id.as_ref())?;
        let page = paginate("context", outlines, input.cursor.as_deref(), CONTEXT_PAGES)?;
        let policy = self.backend.policy(&project.id)?;
        let library = self.backend.library(&project.id)?;
        let mut components = self.component_summaries(&project.id, &library.components)?;
        components.sort_by(|a, b| {
            b.instance_count
                .cmp(&a.instance_count)
                .then_with(|| a.name.cmp(&b.name))
        });
        components.truncate(CONTEXT_COMPONENTS);
        let flows = self.flow_summaries(&project.id)?;
        let link = DesignLink {
            page_id: input.page_id.clone(),
            ..DesignLink::project(project.id.clone())
        }
        .to_path();
        let artboard_count: usize = page
            .items
            .iter()
            .map(|outline| outline.artboards.len())
            .sum();
        let agent = actor.agent.as_ref();
        let flow_note = match flows.len() {
            0 => String::new(),
            count => format!(
                " {count} prototype flow(s); read one with `read` format `prototype` and its \
                 artboardId."
            ),
        };
        let summary = format!(
            "{}: {} page(s), {} artboard(s), {} component(s). You are {} ({}, {}, {} effort). \
             Pass artboard revisions back as `expect` when writing.{flow_note} Link: {}",
            project.name,
            page.items.len(),
            artboard_count,
            library.components.len(),
            actor.display_name,
            agent.map_or("agent", |agent| agent.client_kind.label()),
            agent.map_or("", |agent| agent.model.as_str()),
            agent.map_or("", |agent| agent.reasoning_effort.as_str()),
            link
        );
        answer(
            &ContextOutput {
                project,
                actor,
                pages: page.items,
                enforcement: policy.enforcement,
                rules: policy.rules,
                collections: library.collections,
                components,
                flows,
                link,
                next_cursor: page.next_cursor,
            },
            summary,
        )
    }

    pub(crate) fn selection(&self, input: SelectionInput) -> Handled {
        let project = &input.project_id;
        let selections = self.backend.selections(project)?;
        let resolved = match &input.link {
            None => None,
            Some(link) => Some(self.resolve_link(project, link)?),
        };
        let mut summary = if selections.is_empty() {
            "Nobody has shared a selection.".to_owned()
        } else {
            selections
                .iter()
                .map(|selection| {
                    format!(
                        "{} selected {} layer(s): {}",
                        selection.actor.display_name,
                        selection.node_ids.len(),
                        selection.link
                    )
                })
                .collect::<Vec<_>>()
                .join("; ")
        };
        if let Some(resolved) = &resolved {
            summary.push_str(&match (&resolved.explanation, resolved.found) {
                (_, true) => format!(" The link resolves to {}.", resolved.link.to_path()),
                (Some(explanation), false) => format!(" {explanation}"),
                (None, false) => " The link's target no longer exists.".to_owned(),
            });
        }
        answer(
            &SelectionOutput {
                selections,
                resolved,
            },
            summary,
        )
    }

    fn resolve_link(&self, project: &ProjectId, link: &str) -> Result<ResolvedLink, ProtocolError> {
        let parsed = DesignLink::parse(link).ok_or_else(|| {
            let mut error = invalid_request("link", "That is not a Delight design link.");
            error.details.next_action =
                Some("Pass a link such as /p/prj_…?artboard=ab_…&node=n_….".into());
            error
        })?;
        if parsed.project_id != *project {
            return Err(invalid_request(
                "link",
                "The link points to another project; pass that project's ID.",
            ));
        }
        let mut fallback = DesignLink::project(project.clone());
        let mut problems = Vec::new();
        if let Some(checkpoint) = &parsed.checkpoint_id {
            if self
                .backend
                .checkpoints(project)?
                .iter()
                .any(|candidate| candidate.id == *checkpoint)
            {
                fallback.checkpoint_id = Some(checkpoint.clone());
            } else {
                problems.push(format!("checkpoint {checkpoint} was deleted"));
            }
        }
        let pages = self.backend.pages(project)?;
        if let Some(page) = &parsed.page_id {
            if pages.iter().any(|candidate| candidate.id == *page) {
                fallback.page_id = Some(page.clone());
            } else {
                problems.push(format!("page {page} no longer exists"));
            }
        }
        if let Some(artboard_id) = &parsed.artboard_id {
            match self.backend.artboard(project, artboard_id) {
                Ok(artboard) => {
                    fallback.page_id = Some(artboard.page_id.clone());
                    fallback.artboard_id = Some(artboard.id.clone());
                    let nodes = self.backend.nodes(project, &artboard.id)?;
                    for node in &parsed.node_ids {
                        if nodes.iter().any(|candidate| candidate.id == *node) {
                            fallback.node_ids.push(node.clone());
                        } else {
                            problems.push(format!("layer {node} was deleted or moved"));
                        }
                    }
                }
                Err(_) => problems.push(format!("artboard {artboard_id} no longer exists")),
            }
        } else {
            for node in &parsed.node_ids {
                match self.backend.locate_node(project, node)? {
                    Some(_) => fallback.node_ids.push(node.clone()),
                    None => problems.push(format!("layer {node} was deleted")),
                }
            }
        }
        let found = problems.is_empty();
        Ok(ResolvedLink {
            link: parsed,
            found,
            explanation: (!found).then(|| {
                format!(
                    "The exact target is gone ({}); the closest that still exists is {}.",
                    problems.join(", "),
                    fallback.to_path()
                )
            }),
            fallback: (!found).then_some(fallback),
        })
    }

    pub(crate) fn find(&self, input: FindInput) -> Handled {
        let project = &input.project_id;
        let query = input.query.trim().to_lowercase();
        if query.is_empty() {
            return Err(invalid_request("query", "`query` is empty."));
        }
        let wants = |kind: FindKind| input.kinds.is_empty() || input.kinds.contains(&kind);
        let matches = |text: &str| text.to_lowercase().contains(&query);
        let pages = self.backend.pages(project)?;
        if let Some(page) = input
            .page_id
            .as_ref()
            .filter(|page| !pages.iter().any(|candidate| candidate.id == **page))
        {
            return Err(not_found("page", page.as_str()));
        }
        let page_name = |id: &PageId| {
            pages
                .iter()
                .find(|page| page.id == *id)
                .map(|page| page.name.clone())
        };
        let mut results: Vec<(bool, FindResult)> = Vec::new();
        let exact = |name: &str| name.to_lowercase() == query;

        if wants(FindKind::Page) && input.artboard_id.is_none() {
            for page in pages
                .iter()
                .filter(|page| input.page_id.as_ref().is_none_or(|only| page.id == *only))
                .filter(|page| matches(&page.name))
            {
                results.push((
                    exact(&page.name),
                    FindResult {
                        kind: FindKind::Page,
                        id: page.id.to_string(),
                        name: page.name.clone(),
                        page_id: Some(page.id.clone()),
                        page_name: Some(page.name.clone()),
                        artboard_id: None,
                        artboard_name: None,
                        snippet: None,
                        link: DesignLink {
                            page_id: Some(page.id.clone()),
                            ..DesignLink::project(project.clone())
                        }
                        .to_path(),
                    },
                ));
            }
        }

        let artboards: Vec<Artboard> = self
            .backend
            .artboards(project, input.page_id.as_ref())?
            .into_iter()
            .filter(|artboard| {
                input
                    .artboard_id
                    .as_ref()
                    .is_none_or(|only| artboard.id == *only)
            })
            .collect();
        if let Some(only) = input.artboard_id.as_ref().filter(|_| artboards.is_empty()) {
            return Err(not_found("artboard", only.as_str()));
        }
        let wants_nodes = wants(FindKind::Layer) || wants(FindKind::Text);
        for artboard in &artboards {
            if wants(FindKind::Artboard) && matches(&artboard.name) {
                results.push((
                    exact(&artboard.name),
                    FindResult {
                        kind: FindKind::Artboard,
                        id: artboard.id.to_string(),
                        name: artboard.name.clone(),
                        page_id: Some(artboard.page_id.clone()),
                        page_name: page_name(&artboard.page_id),
                        artboard_id: Some(artboard.id.clone()),
                        artboard_name: Some(artboard.name.clone()),
                        snippet: Some(format!("{} × {}", artboard.width, artboard.height)),
                        link: node_link(project, &artboard.page_id, &artboard.id, None),
                    },
                ));
            }
            if !wants_nodes {
                continue;
            }
            let tree = Tree::new(self.backend.nodes(project, &artboard.id)?);
            let (nodes, _) = tree.walk(&tree.roots(), u32::MAX);
            for (_, node) in nodes {
                let text = text_of(node).filter(|text| matches(text));
                let kind = if wants(FindKind::Layer) && matches(&node.name) {
                    FindKind::Layer
                } else if wants(FindKind::Text) && text.is_some() {
                    FindKind::Text
                } else {
                    continue;
                };
                results.push((
                    exact(&node.name),
                    FindResult {
                        kind,
                        id: node.id.to_string(),
                        name: node.name.clone(),
                        page_id: Some(artboard.page_id.clone()),
                        page_name: page_name(&artboard.page_id),
                        artboard_id: Some(artboard.id.clone()),
                        artboard_name: Some(artboard.name.clone()),
                        snippet: text
                            .or_else(|| text_of(node))
                            .map(|text| truncate_chars(text, 80))
                            .or_else(|| Some(kind_name(node.kind))),
                        link: node_link(project, &artboard.page_id, &artboard.id, Some(&node.id)),
                    },
                ));
            }
        }

        let in_scope = input.page_id.is_none() && input.artboard_id.is_none();
        if in_scope && (wants(FindKind::Component) || wants(FindKind::Variable)) {
            let library = self.backend.library(project)?;
            let link = DesignLink::project(project.clone()).to_path();
            if wants(FindKind::Component) {
                for component in library
                    .components
                    .iter()
                    .filter(|component| matches(&component.name) || matches(&component.description))
                {
                    results.push((
                        exact(&component.name),
                        FindResult {
                            kind: FindKind::Component,
                            id: component.id.to_string(),
                            name: component.name.clone(),
                            page_id: None,
                            page_name: None,
                            artboard_id: component.specimen_artboard_id.clone(),
                            artboard_name: None,
                            snippet: Some(truncate_chars(&component.description, 80))
                                .filter(|snippet| !snippet.is_empty()),
                            link: link.clone(),
                        },
                    ));
                }
            }
            if wants(FindKind::Variable) {
                for variable in library
                    .variables
                    .iter()
                    .filter(|variable| matches(&variable.name) || matches(&variable.css_name))
                {
                    results.push((
                        exact(&variable.name),
                        FindResult {
                            kind: FindKind::Variable,
                            id: variable.id.to_string(),
                            name: variable.name.clone(),
                            page_id: None,
                            page_name: None,
                            artboard_id: None,
                            artboard_name: None,
                            snippet: Some(variable.css_name.clone()),
                            link: link.clone(),
                        },
                    ));
                }
            }
        }

        // Exact name matches first; otherwise keep the map's order.
        results.sort_by_key(|(exact, _)| !exact);
        let results: Vec<FindResult> = results.into_iter().map(|(_, result)| result).collect();
        let total = results.len();
        let page = paginate(
            "find",
            results,
            input.cursor.as_deref(),
            limit(input.limit, 20, 100),
        )?;
        let summary = match page.items.first() {
            None => format!("Nothing matches \"{}\".", input.query.trim()),
            Some(first) => format!(
                "{total} match(es) for \"{}\". First: {} `{}` ({}).",
                input.query.trim(),
                kind_label(first.kind),
                first.name,
                first.link
            ),
        };
        answer(
            &FindOutput {
                results: page.items,
                next_cursor: page.next_cursor,
            },
            summary,
        )
    }

    pub(crate) fn read(&self, input: ReadInput) -> Handled {
        let project_id = &input.project_id;
        let project = self.backend.project(project_id)?;
        let depth = input.depth.unwrap_or(READ_DEPTH).clamp(1, READ_MAX_DEPTH);

        let artboard_id = match (&input.node_id, &input.artboard_id) {
            (Some(node), artboard) => {
                let found = self
                    .backend
                    .locate_node(project_id, node)?
                    .ok_or_else(|| not_found("node", node.as_str()))?;
                if artboard.as_ref().is_some_and(|artboard| *artboard != found) {
                    return Err(invalid_request(
                        "artboardId",
                        format!("Node `{node}` is on artboard `{found}`."),
                    ));
                }
                Some(found)
            }
            (None, artboard) => artboard.clone(),
        };

        let mut output = ReadOutput {
            project_id: project.id.clone(),
            generation: project.generation,
            document_revision: project.document_revision,
            library_revision: project.library_revision,
            artboard_id: None,
            artboard_revision: None,
            tsx: None,
            nodes: Vec::new(),
            outline: Vec::new(),
            prototype: None,
            truncated: false,
            next_cursor: None,
        };

        if input.format == ReadFormat::Prototype {
            let start = match (&artboard_id, &input.page_id) {
                (Some(id), _) => PrototypeStart::Screen(id.clone()),
                (None, Some(page)) => PrototypeStart::Page(page.clone()),
                (None, None) => PrototypeStart::Flows,
            };
            output.artboard_id = artboard_id.clone();
            return self.read_prototype(start, output, &project.name);
        }

        let Some(artboard_id) = artboard_id else {
            // No artboard: the pages and artboards as an outline.
            let mut outline = Vec::new();
            for page in self.page_outlines(project_id, input.page_id.as_ref())? {
                outline.push(OutlineEntry {
                    id: page.page.id.to_string(),
                    kind: "page".into(),
                    name: page.page.name.clone(),
                    depth: 0,
                    child_count: page.artboards.len() as u32,
                });
                for artboard in page.artboards {
                    outline.push(OutlineEntry {
                        id: artboard.id.to_string(),
                        kind: "artboard".into(),
                        name: artboard.name,
                        depth: 1,
                        child_count: 0,
                    });
                }
            }
            let page = paginate("read", outline, input.cursor.as_deref(), READ_OUTLINE_PAGE)?;
            output.outline = page.items;
            output.next_cursor = page.next_cursor;
            let summary = format!(
                "{} outline: {} page(s) and artboard(s). Pass `artboardId` to read one.",
                project.name,
                output.outline.len()
            );
            return answer(&output, summary);
        };

        let artboard = self.backend.artboard(project_id, &artboard_id)?;
        output.artboard_id = Some(artboard.id.clone());
        output.artboard_revision = Some(artboard.revision);
        let tree = Tree::new(self.backend.nodes(project_id, &artboard.id)?);
        let roots = match &input.node_id {
            Some(node) => vec![node.clone()],
            None => tree.roots(),
        };
        let (walked, truncated) = tree.walk(&roots, depth);
        output.truncated = truncated;
        let revision_note = format!(
            "Artboard {} `{}` at revision {}; write with expect.artboards.{} = {}.",
            artboard.id, artboard.name, artboard.revision, artboard.id, artboard.revision
        );

        match input.format {
            ReadFormat::Tsx => {
                let mut depth = depth;
                let mut printed = None;
                let mut note = String::new();
                loop {
                    let (walked, truncated) = tree.walk(&roots, depth);
                    let nodes: Vec<Node> = walked.iter().map(|(_, node)| (*node).clone()).collect();
                    match self
                        .backend
                        .print_tsx(project_id, &artboard, &nodes, &roots)?
                    {
                        Availability::Available(tsx)
                            if tsx.len() > READ_TSX_BUDGET && depth > 1 =>
                        {
                            depth -= 1;
                        }
                        Availability::Available(tsx) => {
                            output.truncated = truncated;
                            printed = Some(tsx);
                            break;
                        }
                        Availability::Unavailable { reason } => {
                            note =
                                format!(" TSX is unavailable ({reason}); returning node records.");
                            output.nodes = nodes;
                            break;
                        }
                    }
                }
                output.tsx = printed;
                let summary = format!(
                    "{revision_note} {} level(s){}.{note}",
                    depth,
                    if output.truncated {
                        ", deeper layers left out"
                    } else {
                        ""
                    }
                );
                answer(&output, summary)
            }
            ReadFormat::Nodes => {
                let nodes: Vec<Node> = walked.into_iter().map(|(_, node)| node.clone()).collect();
                let page = paginate("read", nodes, input.cursor.as_deref(), READ_NODES_PAGE)?;
                output.nodes = page.items;
                output.next_cursor = page.next_cursor;
                let summary = format!("{revision_note} {} node(s).", output.nodes.len());
                answer(&output, summary)
            }
            ReadFormat::Prototype => self.read_prototype(
                PrototypeStart::Screen(artboard.id.clone()),
                output,
                &project.name,
            ),
            ReadFormat::Outline => {
                let outline: Vec<OutlineEntry> = walked
                    .into_iter()
                    .map(|(level, node)| OutlineEntry {
                        id: node.id.to_string(),
                        kind: kind_name(node.kind),
                        name: node.name.clone(),
                        depth: level,
                        child_count: tree.children_of(&node.id).len() as u32,
                    })
                    .collect();
                let page = paginate("read", outline, input.cursor.as_deref(), READ_OUTLINE_PAGE)?;
                output.outline = page.items;
                output.next_cursor = page.next_cursor;
                let summary = format!("{revision_note} {} layer(s).", output.outline.len());
                answer(&output, summary)
            }
        }
    }
}

fn kind_label(kind: FindKind) -> &'static str {
    match kind {
        FindKind::Page => "page",
        FindKind::Artboard => "artboard",
        FindKind::Layer => "layer",
        FindKind::Text => "text",
        FindKind::Component => "component",
        FindKind::Variable => "variable",
    }
}
