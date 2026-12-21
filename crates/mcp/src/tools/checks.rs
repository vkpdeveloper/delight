//! `inspect` and `export`.

use super::reads::Tree;
use super::{Handled, McpTools, answer, modes_label};
use crate::backend::{Availability, Backend};
use crate::util::{error, invalid_request, missing, not_found, sha256_hex};
use delight_protocol::mcp::{
    ExportFile, ExportInput, ExportInteraction, ExportKind, ExportManifest, ExportNodeRef,
    ExportOutput, InspectInput, InspectOutput, RenderResult,
};
use delight_protocol::{
    ArtboardId, CheckNotRun, CheckStatus, ErrorCode, IssueStatus, Node, NodeId, ProjectId,
    ProtocolError, PrototypeNames, describe,
};
use std::collections::{BTreeMap, BTreeSet};

/// The most renders one `inspect` call asks for.
const MAX_RENDERS: usize = 48;
/// The widths `inspect` accepts, in CSS pixels.
const MIN_WIDTH: f64 = 1.0;
const MAX_WIDTH: f64 = 7680.0;

fn file_name(name: &str) -> String {
    let words: String = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => first.to_ascii_uppercase().to_string() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect();
    if words.is_empty() {
        "Artboard".into()
    } else {
        words
    }
}

impl<B: Backend> McpTools<B> {
    pub(crate) fn inspect(&self, input: InspectInput) -> Handled {
        let project = &input.project_id;
        let artboard = self.backend.artboard(project, &input.artboard_id)?;
        if let Some(node) = &input.node_id {
            let located = self.backend.locate_node(project, node)?;
            if located.as_ref() != Some(&artboard.id) {
                return Err(not_found("node on this artboard", node.as_str()));
            }
        }
        if let Some(width) = input
            .widths
            .iter()
            .find(|width| !(MIN_WIDTH..=MAX_WIDTH).contains(*width))
        {
            return Err(invalid_request(
                "widths",
                format!("Width {width} is outside {MIN_WIDTH} to {MAX_WIDTH} px."),
            ));
        }
        let mut filled = input;
        if filled.widths.is_empty() {
            filled.widths = vec![artboard.width];
        }
        if filled.modes.is_empty() {
            filled.modes = vec![artboard.modes.clone()];
        }
        let states: Vec<Option<String>> = if filled.states.is_empty() {
            vec![None]
        } else {
            filled.states.iter().cloned().map(Some).collect()
        };
        let combinations = filled.widths.len() * filled.modes.len() * states.len();
        if combinations > MAX_RENDERS {
            let mut error = invalid_request(
                "widths",
                format!("That is {combinations} renders; ask for at most {MAX_RENDERS} at once."),
            );
            error.details.next_action =
                Some("Inspect fewer widths, modes or states per call.".into());
            return Err(error);
        }
        let renders = match self.backend.inspect(&filled, &artboard)? {
            Availability::Available(renders) => renders,
            Availability::Unavailable { reason } => {
                let mut renders = Vec::with_capacity(combinations);
                for width in &filled.widths {
                    for modes in &filled.modes {
                        for state in &states {
                            renders.push(RenderResult {
                                width: *width,
                                modes: modes.clone(),
                                state: state.clone(),
                                result: CheckStatus::Unavailable(CheckNotRun {
                                    reason: reason.clone(),
                                }),
                                screenshot_url: None,
                                layout: Vec::new(),
                                issues: Vec::new(),
                            });
                        }
                    }
                }
                renders
            }
        };
        let unavailable = renders
            .iter()
            .filter(|render| matches!(render.result, CheckStatus::Unavailable(_)))
            .count();
        let modes: BTreeSet<String> = filled.modes.iter().map(modes_label).collect();
        let summary = if unavailable == renders.len() {
            let reason = match renders.first().map(|render| &render.result) {
                Some(CheckStatus::Unavailable(not_run)) => not_run.reason.clone(),
                _ => "no renders".into(),
            };
            format!(
                "Could not render {} at {} px in {}: {reason}. This is not a pass; the visual \
                 check is still open.",
                artboard.name,
                widths_label(&filled.widths),
                modes.into_iter().collect::<Vec<_>>().join(" and ")
            )
        } else {
            let failed = renders
                .iter()
                .filter(|render| matches!(render.result, CheckStatus::Failed(_)))
                .count();
            format!(
                "Rendered {} of {} combination(s) of {}; {failed} failed, {unavailable} unavailable.",
                renders.len() - unavailable,
                renders.len(),
                artboard.name
            )
        };
        answer(
            &InspectOutput {
                artboard_id: artboard.id,
                revision: artboard.revision,
                renders,
            },
            summary,
        )
    }

    pub(crate) fn export(&self, input: ExportInput) -> Handled {
        let project = &input.project_id;
        let issues = self.backend.issues(project)?;
        let mut output = if input.kind == ExportKind::Tsx && input.checkpoint_id.is_none() {
            self.export_tsx(&input)?
        } else {
            self.backend.export(&input)?
        };
        let scope = match (&input.artboard_id, &input.node_id) {
            (Some(artboard), _) => Some(artboard.clone()),
            (None, Some(node)) => self.backend.locate_node(project, node)?,
            (None, None) => None,
        };
        output.open_issues = issues
            .into_iter()
            .filter(|issue| issue.status == IssueStatus::Open)
            .filter(|issue| {
                scope
                    .as_ref()
                    .is_none_or(|artboard| issue.artboard_id.as_ref() == Some(artboard))
            })
            .collect();
        let files: Vec<&str> = output.files.iter().map(|file| file.path.as_str()).collect();
        let summary = format!(
            "Exported {}. {} open issue(s) travel with it.{}",
            files.join(", "),
            output.open_issues.len(),
            if output.manifest.unverified.is_empty() {
                String::new()
            } else {
                format!(" Not verified: {}.", output.manifest.unverified.join("; "))
            }
        );
        answer(&output, summary)
    }

    fn export_tsx(&self, input: &ExportInput) -> Result<ExportOutput, ProtocolError> {
        let project = &input.project_id;
        let artboard_id = match (&input.artboard_id, &input.node_id) {
            (Some(artboard), _) => artboard.clone(),
            (None, Some(node)) => self
                .backend
                .locate_node(project, node)?
                .ok_or_else(|| not_found("node", node.as_str()))?,
            (None, None) => {
                return Err(missing("artboardId", "Name the artboard to export as TSX."));
            }
        };
        let artboard = self.backend.artboard(project, &artboard_id)?;
        let tree = Tree::new(self.backend.nodes(project, &artboard.id)?);
        let roots = match &input.node_id {
            Some(node) => vec![node.clone()],
            None => tree.roots(),
        };
        let (walked, _) = tree.walk(&roots, u32::MAX);
        let nodes: Vec<_> = walked.iter().map(|(_, node)| (*node).clone()).collect();
        let components: BTreeSet<_> = nodes
            .iter()
            .filter_map(|node| {
                node.instance
                    .as_ref()
                    .map(|instance| instance.component_id.clone())
            })
            .collect();
        let tsx = match self.backend.print_tsx(project, &artboard, &nodes, &roots)? {
            Availability::Available(tsx) => tsx,
            Availability::Unavailable { reason } => {
                let mut error = error(
                    ErrorCode::UnsupportedFormat,
                    format!("TSX export is unavailable here ({reason})."),
                );
                error.details.next_action =
                    Some("Try again once the runtime's printer is attached.".into());
                return Err(error);
            }
        };
        let path = format!("{}.tsx", file_name(&artboard.name));
        let node_refs = node_refs(&tsx, &path, &nodes);
        let interactions = self.markup_interactions(project, &nodes)?;
        let mut unverified = vec!["visual: render_unavailable".to_owned()];
        if !input.modes.is_empty() || !input.widths.is_empty() {
            unverified.push("widths and modes only apply to PNG exports".into());
        }
        Ok(ExportOutput {
            checkpoint_id: None,
            files: vec![ExportFile {
                path,
                bytes: tsx.len() as u64,
                sha256: sha256_hex(tsx.as_bytes()),
                url: None,
                contents: Some(tsx),
            }],
            manifest: ExportManifest {
                dependencies: Vec::new(),
                components: components.into_iter().collect(),
                missing_fonts: Vec::new(),
                unverified,
                lossy: Vec::new(),
                node_refs,
                interactions,
            },
            open_issues: Vec::new(),
        })
    }
}

impl<B: Backend> McpTools<B> {
    /// The interactions a TSX export carries as `<Interaction>` elements,
    /// each with its sentence. The markup keeps them as they are, so none
    /// becomes a callback.
    fn markup_interactions(
        &self,
        project: &ProjectId,
        nodes: &[Node],
    ) -> Result<Vec<ExportInteraction>, ProtocolError> {
        if nodes.iter().all(|node| node.interactions.is_empty()) {
            return Ok(Vec::new());
        }
        let mut names = MarkupNames::default();
        for artboard in self.backend.artboards(project, None)? {
            names.screens.insert(artboard.id, artboard.name);
        }
        for node in nodes {
            names.layers.insert(node.id.clone(), node.name.clone());
        }
        for node in nodes {
            for interaction in &node.interactions {
                if let Some(target) = interaction.node()
                    && !names.layers.contains_key(target)
                    && let Some(found) = self.backend.node(project, target)?
                {
                    names.layers.insert(found.id, found.name);
                }
            }
        }
        Ok(nodes
            .iter()
            .flat_map(|node| {
                node.interactions
                    .iter()
                    .map(|interaction| ExportInteraction {
                        node_id: node.id.clone(),
                        interaction: interaction.clone(),
                        summary: describe(interaction, &node.name, &names),
                        handler: None,
                    })
            })
            .collect())
    }
}

/// Screen and layer names for the sentences of a TSX export.
#[derive(Default)]
struct MarkupNames {
    screens: BTreeMap<ArtboardId, String>,
    layers: BTreeMap<NodeId, String>,
}

impl PrototypeNames for MarkupNames {
    fn screen(&self, id: &ArtboardId) -> Option<String> {
        self.screens.get(id).cloned()
    }

    fn layer(&self, id: &NodeId) -> Option<String> {
        self.layers.get(id).cloned()
    }
}

fn widths_label(widths: &[f64]) -> String {
    widths
        .iter()
        .map(|width| width.to_string())
        .collect::<Vec<_>>()
        .join(" and ")
}

/// Where each printed node's opening tag sits in `tsx`, found by its
/// `data-id` attribute.
fn node_refs(tsx: &str, file: &str, nodes: &[Node]) -> Vec<ExportNodeRef> {
    nodes
        .iter()
        .filter_map(|node| {
            let marker = format!("data-id=\"{}\"", node.id);
            let at = tsx.find(&marker)?;
            let open = tsx[..at].rfind('<')?;
            let element: String = tsx[open + 1..]
                .chars()
                .take_while(|c| !c.is_whitespace() && *c != '>' && *c != '/')
                .collect();
            let before = &tsx[..open];
            let line = before.matches('\n').count() + 1;
            let column = before
                .rfind('\n')
                .map_or(before.chars().count(), |newline| {
                    before[newline + 1..].chars().count()
                })
                + 1;
            Some(ExportNodeRef {
                node_id: node.id.clone(),
                name: node.name.clone(),
                kind: node.kind,
                file: file.to_owned(),
                line: line as u32,
                column: column as u32,
                element,
            })
        })
        .collect()
}
