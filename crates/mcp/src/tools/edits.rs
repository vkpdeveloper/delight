//! `canvas`, `write`, `tokens`, `components`, `assets`, `lint`, `history`
//! and `checkpoint`.

use super::{
    Handled, McpTools, answer, check_label, only_ops, same_project, summarize_component,
    write_summary,
};
use crate::backend::{
    AssetUpload, Availability, Backend, CheckpointRequest, LintScope, RecoverRequest,
};
use crate::identity::AgentSession;
use crate::paging::{limit, paginate};
use crate::util::{base64_decode, error, invalid_request, missing, not_found, truncate_chars};
use delight_protocol::mcp::{
    AssetsAction, AssetsInput, AssetsOutput, CanvasInput, CanvasOutput, CheckpointAction,
    CheckpointInput, CheckpointOutput, ComponentsAction, ComponentsInput, ComponentsOutput,
    HistoryAction, HistoryInput, HistoryOutput, InstanceUsage, IssueFilter, LintAction, LintInput,
    LintOutput, ResolutionStep, TokenUsage, TokensAction, TokensInput, TokensOutput,
};
use delight_protocol::{
    CheckNotRun, CheckStatus, CheckSummary, CheckpointVersion, DesignLink, ErrorCode,
    ExceptionScope, Issue, Op, OpScope, ProjectId, PropValue, ProtocolError, RecordException,
    RecoverMode, VariableValue, VersionRef, WriteRequest,
};
use std::collections::{BTreeMap, BTreeSet};

/// The largest asset upload, before base64.
pub const MAX_ASSET_BYTES: usize = 10 * 1024 * 1024;
/// The longest alias chain `tokens resolve` follows.
const MAX_ALIAS_DEPTH: usize = 32;

fn is_token_op(op: &Op) -> bool {
    matches!(
        op,
        Op::CreateCollection(_)
            | Op::UpdateCollection(_)
            | Op::DeleteCollection(_)
            | Op::AddMode(_)
            | Op::RenameMode(_)
            | Op::RemoveMode(_)
            | Op::CreateVariable(_)
            | Op::UpdateVariable(_)
            | Op::DuplicateVariable(_)
            | Op::DeleteVariable(_)
            | Op::ReplaceVariable(_)
    )
}

fn is_component_op(op: &Op) -> bool {
    matches!(
        op,
        Op::CreateComponent(_) | Op::UpdateComponent(_) | Op::DeleteComponent(_)
    )
}

fn is_asset_op(op: &Op) -> bool {
    matches!(
        op,
        Op::AddAsset(_) | Op::RenameAsset(_) | Op::DeleteAsset(_)
    )
}

fn is_canvas_op(op: &Op) -> bool {
    op.scope() == OpScope::Document || matches!(op, Op::UpdateArtboard(_))
}

fn issue_matches(issue: &Issue, filter: &IssueFilter) -> bool {
    filter
        .page_id
        .as_ref()
        .is_none_or(|page| issue.page_id.as_ref() == Some(page))
        && filter
            .artboard_id
            .as_ref()
            .is_none_or(|artboard| issue.artboard_id.as_ref() == Some(artboard))
        && filter
            .component_id
            .as_ref()
            .is_none_or(|component| issue.component_id.as_ref() == Some(component))
        && filter.rule.as_ref().is_none_or(|rule| issue.rule == *rule)
        && filter
            .severity
            .is_none_or(|severity| issue.severity == severity)
        && filter.status.is_none_or(|status| issue.status == status)
        && filter.actor_id.as_ref().is_none_or(|actor| {
            issue.change_author.as_ref() == Some(actor) || issue.reported_by == *actor
        })
}

fn unavailable_checks(reason: &str) -> CheckSummary {
    let not_run = || {
        CheckStatus::Unavailable(CheckNotRun {
            reason: reason.to_owned(),
        })
    };
    CheckSummary {
        structure: not_run(),
        shadcn: not_run(),
        visual: CheckStatus::Unavailable(CheckNotRun {
            reason: "render_unavailable".into(),
        }),
    }
}

fn checkpoint_link(project: &ProjectId, checkpoint: &delight_protocol::CheckpointId) -> String {
    DesignLink {
        checkpoint_id: Some(checkpoint.clone()),
        ..DesignLink::project(project.clone())
    }
    .to_path()
}

impl<B: Backend> McpTools<B> {
    pub(crate) fn canvas(&self, input: CanvasInput, session: &mut AgentSession) -> Handled {
        let project = input.project_id.clone();
        if input.ops.is_empty() {
            let pages = self.page_outlines(&project, input.page_id.as_ref())?;
            let artboards: usize = pages.iter().map(|page| page.artboards.len()).sum();
            let summary = format!("{} page(s), {artboards} artboard(s).", pages.len());
            return answer(
                &CanvasOutput {
                    pages,
                    result: None,
                },
                summary,
            );
        }
        if let Some(index) = input.ops.iter().position(|op| !is_canvas_op(op)) {
            let mut error = invalid_request(
                &format!("ops[{index}]"),
                "`canvas` takes page, artboard and project ops; send layer edits with `write`.",
            );
            error.details.op_index = Some(index as u32);
            return Err(error);
        }
        let request = WriteRequest {
            project_id: project.clone(),
            operation_id: input.operation_id.ok_or_else(|| {
                missing("operationId", "Make a unique operation ID for this change.")
            })?,
            expect: input.expect.ok_or_else(|| {
                missing(
                    "expect",
                    "Pass the generation and document revision from `context` or `read`.",
                )
            })?,
            ops: input.ops,
            dry_run: input.dry_run,
            label: input.label,
        };
        let result = self.commit(&request, session)?;
        let pages = self.page_outlines(&project, None)?;
        let summary = write_summary(&result);
        answer(
            &CanvasOutput {
                pages,
                result: Some(result),
            },
            summary,
        )
    }

    pub(crate) fn write(&self, request: WriteRequest, session: &mut AgentSession) -> Handled {
        let result = self.commit(&request, session)?;
        let summary = write_summary(&result);
        answer(&result, summary)
    }

    pub(crate) fn tokens(&self, input: TokensInput, session: &mut AgentSession) -> Handled {
        let project = &input.project_id;
        let mut output = TokensOutput {
            collections: Vec::new(),
            variables: Vec::new(),
            chain: Vec::new(),
            usages: Vec::new(),
            usage_counts: BTreeMap::new(),
            result: None,
            next_cursor: None,
        };
        if input.action == TokensAction::Apply {
            let request = input
                .write
                .as_ref()
                .ok_or_else(|| missing("write", "Pass the variable ops as a `write` batch."))?;
            same_project(request, project)?;
            only_ops(
                request,
                "tokens",
                is_token_op,
                "collection, mode and variable ops",
            )?;
            let result = self.commit(request, session)?;
            let summary = write_summary(&result);
            output.result = Some(result);
            return answer(&output, summary);
        }
        let library = self.backend.library(project)?;
        let variable = || {
            let id = input.variable_id.as_ref().ok_or_else(|| {
                missing("variableId", "Name the variable; `tokens list` shows them.")
            })?;
            library
                .variables
                .iter()
                .find(|variable| variable.id == *id)
                .ok_or_else(|| not_found("variable", id.as_str()))
        };
        let summary = match input.action {
            TokensAction::List => {
                let query = input.query.as_deref().map(str::to_lowercase);
                output.collections = library
                    .collections
                    .iter()
                    .filter(|collection| {
                        input
                            .collection_id
                            .as_ref()
                            .is_none_or(|only| collection.id == *only)
                    })
                    .cloned()
                    .collect();
                let variables: Vec<_> = library
                    .variables
                    .iter()
                    .filter(|variable| {
                        input
                            .collection_id
                            .as_ref()
                            .is_none_or(|only| variable.collection_id == *only)
                    })
                    .filter(|variable| {
                        query.as_ref().is_none_or(|query| {
                            variable.name.to_lowercase().contains(query)
                                || variable.css_name.to_lowercase().contains(query)
                        })
                    })
                    .cloned()
                    .collect();
                let total = variables.len();
                let page = paginate("tokens", variables, input.cursor.as_deref(), 100)?;
                output.variables = page.items;
                output.next_cursor = page.next_cursor;
                format!(
                    "{} collection(s), {total} variable(s).",
                    output.collections.len()
                )
            }
            TokensAction::Get => {
                let variable = variable()?.clone();
                output.collections = library
                    .collections
                    .iter()
                    .filter(|collection| collection.id == variable.collection_id)
                    .cloned()
                    .collect();
                let summary = format!("{} ({}).", variable.name, variable.css_name);
                output.variables = vec![variable];
                summary
            }
            TokensAction::Resolve => {
                let mut current = variable()?;
                let mut seen = BTreeSet::new();
                loop {
                    if !seen.insert(current.id.clone()) || seen.len() > MAX_ALIAS_DEPTH {
                        let mut error = error(
                            ErrorCode::TokenCycle,
                            format!("The aliases of `{}` loop back on themselves.", current.name),
                        );
                        error.details.next_action = Some("Point one alias at a raw value.".into());
                        return Err(error);
                    }
                    let collection = library
                        .collections
                        .iter()
                        .find(|collection| collection.id == current.collection_id)
                        .ok_or_else(|| not_found("collection", current.collection_id.as_str()))?;
                    let mode = input
                        .modes
                        .get(&collection.id)
                        .cloned()
                        .unwrap_or_else(|| collection.default_mode_id.clone());
                    let value = current.values.get(&mode).cloned().ok_or_else(|| {
                        error(
                            ErrorCode::UnresolvedAlias,
                            format!("`{}` has no value in mode `{mode}`.", current.name),
                        )
                    })?;
                    let next = match &value {
                        VariableValue::Alias(target) => Some(target.variable_id.clone()),
                        _ => None,
                    };
                    output.chain.push(ResolutionStep {
                        variable_id: current.id.clone(),
                        name: current.name.clone(),
                        mode_id: mode,
                        value,
                    });
                    let Some(next) = next else {
                        break;
                    };
                    let Some(target) = library
                        .variables
                        .iter()
                        .find(|variable| variable.id == next)
                    else {
                        return Err(error(
                            ErrorCode::UnresolvedAlias,
                            format!("`{}` points at missing variable `{next}`.", current.name),
                        ));
                    };
                    current = target;
                }
                let names: Vec<&str> = output.chain.iter().map(|step| step.name.as_str()).collect();
                let last = output
                    .chain
                    .last()
                    .and_then(|step| serde_json::to_string(&step.value).ok())
                    .unwrap_or_default();
                format!("{} resolves to {last}.", names.join(" → "))
            }
            TokensAction::Usages => {
                let variable = variable()?;
                let mut usages = Vec::new();
                for artboard in self.backend.artboards(project, None)? {
                    for node in self.backend.nodes(project, &artboard.id)? {
                        for (key, value) in &node.props {
                            if matches!(value, PropValue::Token(token) if token.variable_id == variable.id)
                            {
                                *output.usage_counts.entry(artboard.id.clone()).or_insert(0) += 1;
                                usages.push(TokenUsage {
                                    node_id: Some(node.id.clone()),
                                    artboard_id: Some(artboard.id.clone()),
                                    key: Some(key.as_str().to_owned()),
                                    variable_id: None,
                                    component_id: None,
                                });
                            }
                        }
                    }
                }
                for alias in &library.variables {
                    let aliases = alias.values.values().any(|value| {
                        matches!(value, VariableValue::Alias(target) if target.variable_id == variable.id)
                    });
                    if aliases {
                        usages.push(TokenUsage {
                            node_id: None,
                            artboard_id: None,
                            key: None,
                            variable_id: Some(alias.id.clone()),
                            component_id: None,
                        });
                    }
                }
                for component in &library.components {
                    if component.tsx.contains(&variable.css_name)
                        || component.base_classes.contains(&variable.css_name)
                    {
                        usages.push(TokenUsage {
                            node_id: None,
                            artboard_id: None,
                            key: None,
                            variable_id: None,
                            component_id: Some(component.id.clone()),
                        });
                    }
                }
                let total = usages.len();
                let page = paginate("tokens", usages, input.cursor.as_deref(), 200)?;
                output.usages = page.items;
                output.next_cursor = page.next_cursor;
                format!("{} is used {total} time(s).", variable.name)
            }
            TokensAction::Apply => unreachable!("handled above"),
        };
        answer(&output, summary)
    }

    pub(crate) fn components(&self, input: ComponentsInput, session: &mut AgentSession) -> Handled {
        let project = &input.project_id;
        let mut output = ComponentsOutput {
            components: Vec::new(),
            definition: None,
            usages: Vec::new(),
            dependents: Vec::new(),
            result: None,
            next_cursor: None,
        };
        if input.action == ComponentsAction::Apply {
            let request = input
                .write
                .as_ref()
                .ok_or_else(|| missing("write", "Pass the component ops as a `write` batch."))?;
            same_project(request, project)?;
            only_ops(request, "components", is_component_op, "component ops")?;
            let result = self.commit(request, session)?;
            let summary = write_summary(&result);
            output.result = Some(result);
            return answer(&output, summary);
        }
        let library = self.backend.library(project)?;
        let component = || {
            let id = input.component_id.as_ref().ok_or_else(|| {
                missing(
                    "componentId",
                    "Name the component; `components list` shows them.",
                )
            })?;
            library
                .components
                .iter()
                .find(|component| component.id == *id)
                .ok_or_else(|| not_found("component", id.as_str()))
        };
        let summary = match input.action {
            ComponentsAction::List => {
                let query = input.query.as_deref().map(str::to_lowercase);
                let mut matching: Vec<_> = library
                    .components
                    .iter()
                    .filter(|component| {
                        query.as_ref().is_none_or(|query| {
                            component.name.to_lowercase().contains(query)
                                || component.description.to_lowercase().contains(query)
                        })
                    })
                    .cloned()
                    .collect();
                matching.sort_by(|a, b| a.name.cmp(&b.name));
                let summaries = self.component_summaries(project, &matching)?;
                let total = summaries.len();
                let page = paginate("components", summaries, input.cursor.as_deref(), 50)?;
                output.components = page.items;
                output.next_cursor = page.next_cursor;
                let names: Vec<&str> = output.components.iter().map(|c| c.name.as_str()).collect();
                format!("{total} component(s): {}.", names.join(", "))
            }
            ComponentsAction::Get => {
                let definition = component()?.clone();
                let count = self
                    .backend
                    .instance_counts(project)?
                    .get(&definition.id)
                    .copied();
                output.components = vec![summarize_component(&definition, count)];
                let summary = format!(
                    "{}: {} variant axis/axes, {} propert(ies), {} instance(s).",
                    definition.name,
                    definition.variants.len(),
                    definition.properties.len(),
                    count.unwrap_or(0)
                );
                output.definition = Some(definition);
                summary
            }
            ComponentsAction::Usages => {
                let definition = component()?;
                let mut usages = Vec::new();
                for artboard in self.backend.artboards(project, None)? {
                    for node in self.backend.nodes(project, &artboard.id)? {
                        let Some(instance) = &node.instance else {
                            continue;
                        };
                        if instance.component_id != definition.id {
                            continue;
                        }
                        usages.push(InstanceUsage {
                            node_id: node.id.clone(),
                            artboard_id: artboard.id.clone(),
                            page_id: artboard.page_id.clone(),
                            variants: instance.variants.clone(),
                            overrides: node.props.len() as u32,
                        });
                    }
                }
                let tag = format!("<{}", definition.name);
                output.dependents = library
                    .components
                    .iter()
                    .filter(|other| other.id != definition.id)
                    .filter(|other| {
                        other.tsx.contains(&tag)
                            || other
                                .slots
                                .iter()
                                .any(|slot| slot.allowed_components.contains(&definition.id))
                    })
                    .map(|other| other.id.clone())
                    .collect();
                let total = usages.len();
                let page = paginate("components", usages, input.cursor.as_deref(), 200)?;
                output.usages = page.items;
                output.next_cursor = page.next_cursor;
                format!(
                    "{} has {total} instance(s) and {} dependent component(s).",
                    definition.name,
                    output.dependents.len()
                )
            }
            ComponentsAction::Apply => unreachable!("handled above"),
        };
        answer(&output, summary)
    }

    pub(crate) fn assets(&self, input: AssetsInput, session: &mut AgentSession) -> Handled {
        let project = &input.project_id;
        let mut output = AssetsOutput {
            assets: Vec::new(),
            url: None,
            result: None,
            next_cursor: None,
        };
        let summary =
            match input.action {
                AssetsAction::List => {
                    let assets = self.backend.library(project)?.assets;
                    let total = assets.len();
                    let page = paginate("assets", assets, input.cursor.as_deref(), 100)?;
                    output.assets = page.items;
                    output.next_cursor = page.next_cursor;
                    format!("{total} asset(s).")
                }
                AssetsAction::Get => {
                    let id = input.asset_id.as_ref().ok_or_else(|| {
                        missing("assetId", "Name the asset; `assets list` shows them.")
                    })?;
                    let asset = self
                        .backend
                        .library(project)?
                        .assets
                        .into_iter()
                        .find(|asset| asset.id == *id)
                        .ok_or_else(|| not_found("asset", id.as_str()))?;
                    let url = self.backend.asset_url(project, &asset.id);
                    let summary = format!(
                        "{} ({}, {} bytes): {url}",
                        asset.name, asset.mime, asset.bytes
                    );
                    output.url = Some(url);
                    output.assets = vec![asset];
                    summary
                }
                AssetsAction::Upload => {
                    let name = input
                        .name
                        .as_deref()
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .ok_or_else(|| missing("name", "Name the file, such as `avatar.png`."))?;
                    let mime = input.mime.as_deref().ok_or_else(|| {
                        missing("mime", "Give the media type, such as `image/png`.")
                    })?;
                    if !(mime.starts_with("image/") || mime.starts_with("font/")) {
                        return Err(invalid_request(
                            "mime",
                            "Assets are images (`image/…`) or fonts (`font/…`).",
                        ));
                    }
                    let data = input
                        .data_base64
                        .as_deref()
                        .ok_or_else(|| missing("dataBase64", "Send the file's bytes as base64."))?;
                    if data.len() > MAX_ASSET_BYTES / 3 * 4 + 1024 {
                        let mut error = error(
                            ErrorCode::PayloadTooLarge,
                            format!("Assets are at most {} MiB.", MAX_ASSET_BYTES / 1024 / 1024),
                        );
                        error.details.path = Some("dataBase64".into());
                        return Err(error);
                    }
                    let bytes = base64_decode(data)
                        .filter(|bytes| !bytes.is_empty())
                        .ok_or_else(|| {
                            invalid_request("dataBase64", "`dataBase64` is not valid base64.")
                        })?;
                    if bytes.len() > MAX_ASSET_BYTES {
                        let mut error = error(
                            ErrorCode::PayloadTooLarge,
                            format!("Assets are at most {} MiB.", MAX_ASSET_BYTES / 1024 / 1024),
                        );
                        error.details.path = Some("dataBase64".into());
                        return Err(error);
                    }
                    let operation_id = input.operation_id.as_ref().ok_or_else(|| {
                        missing("operationId", "Make a unique operation ID for this upload.")
                    })?;
                    let expect = input.expect.as_ref().ok_or_else(|| {
                        missing(
                            "expect",
                            "Pass the generation and library revision you read.",
                        )
                    })?;
                    let actor = self.actor(session, project)?;
                    let (asset, result) = self.backend.upload_asset(
                        &AssetUpload {
                            project_id: project,
                            name,
                            mime,
                            bytes: &bytes,
                            operation_id,
                            expect,
                        },
                        &actor,
                    )?;
                    let url = self.backend.asset_url(project, &asset.id);
                    let reused = result.created.is_empty() && !result.replayed;
                    let summary = if reused {
                        format!(
                            "The same file is already in the library as `{}`: {url}",
                            asset.id
                        )
                    } else {
                        format!(
                            "Uploaded `{}` as {}: {url}. {}",
                            asset.name,
                            asset.id,
                            write_summary(&result)
                        )
                    };
                    output.url = Some(url);
                    output.assets = vec![asset];
                    output.result = Some(result);
                    summary
                }
                AssetsAction::Apply => {
                    let request = input.write.as_ref().ok_or_else(|| {
                        missing("write", "Pass the asset ops as a `write` batch.")
                    })?;
                    same_project(request, project)?;
                    only_ops(request, "assets", is_asset_op, "asset ops")?;
                    let result = self.commit(request, session)?;
                    let summary = write_summary(&result);
                    output.result = Some(result);
                    summary
                }
            };
        answer(&output, summary)
    }

    pub(crate) fn lint(&self, input: LintInput, session: &mut AgentSession) -> Handled {
        let project = &input.project_id;
        let mut output = LintOutput {
            issues: Vec::new(),
            checks: None,
            result: None,
            next_cursor: None,
        };
        let issue = |issues: &[Issue]| -> Result<Issue, ProtocolError> {
            let id = input
                .issue_id
                .as_ref()
                .ok_or_else(|| missing("issueId", "Name the issue; `lint list` shows them."))?;
            issues
                .iter()
                .find(|issue| issue.id == *id)
                .cloned()
                .ok_or_else(|| not_found("issue", id.as_str()))
        };
        let summary = match input.action {
            LintAction::Run => {
                let scope = LintScope {
                    artboard_id: input.artboard_id.clone(),
                    node_id: input.node_id.clone(),
                };
                let mut filter = input.filter.clone();
                if filter.artboard_id.is_none() {
                    filter.artboard_id.clone_from(&scope.artboard_id);
                }
                match self.backend.lint(project, &scope)? {
                    Availability::Available(run) => {
                        output.checks = Some(run.checks);
                        output.issues = run
                            .issues
                            .into_iter()
                            .filter(|issue| issue_matches(issue, &filter))
                            .collect();
                        format!("Checked: {} issue(s).", output.issues.len())
                    }
                    Availability::Unavailable { reason } => {
                        let code = reason
                            .split(':')
                            .next()
                            .unwrap_or("lint_runner_missing")
                            .trim();
                        output.checks = Some(unavailable_checks(code));
                        output.issues = self
                            .backend
                            .issues(project)?
                            .into_iter()
                            .filter(|issue| issue_matches(issue, &filter))
                            .collect();
                        format!(
                            "The checks could not run ({reason}). Showing {} issue(s) found earlier; \
                             nothing here is a pass.",
                            output.issues.len()
                        )
                    }
                }
            }
            LintAction::List => {
                let mut filter = input.filter.clone();
                if filter.artboard_id.is_none() {
                    filter.artboard_id.clone_from(&input.artboard_id);
                }
                let issues: Vec<Issue> = self
                    .backend
                    .issues(project)?
                    .into_iter()
                    .filter(|issue| issue_matches(issue, &filter))
                    .filter(|issue| {
                        input
                            .node_id
                            .as_ref()
                            .is_none_or(|node| issue.node_id.as_ref() == Some(node))
                    })
                    .collect();
                let total = issues.len();
                let page = paginate("lint", issues, input.cursor.as_deref(), 100)?;
                output.issues = page.items;
                output.next_cursor = page.next_cursor;
                format!("{total} issue(s).")
            }
            LintAction::ApplyFix => {
                let issue = issue(&self.backend.issues(project)?)?;
                let index = input.suggestion.unwrap_or(0) as usize;
                let fix = issue.suggestions.get(index).ok_or_else(|| {
                    let mut error = invalid_request(
                        "suggestion",
                        format!(
                            "Issue `{}` has {} suggested fix(es).",
                            issue.id,
                            issue.suggestions.len()
                        ),
                    );
                    error.details.next_action =
                        Some("Pick a suggestion by its index from `lint list`.".into());
                    error
                })?;
                let request = WriteRequest {
                    project_id: project.clone(),
                    operation_id: input.operation_id.clone().ok_or_else(|| {
                        missing("operationId", "Make a unique operation ID for this fix.")
                    })?,
                    expect: input.expect.clone().ok_or_else(|| {
                        missing(
                            "expect",
                            "Pass the revisions of the artboard the fix changes.",
                        )
                    })?,
                    ops: fix.ops.clone(),
                    dry_run: false,
                    label: Some(truncate_chars(&format!("Fixing {}", issue.rule), 80)),
                };
                let result = self.commit(&request, session)?;
                let summary = format!(
                    "Applied \"{}\". {} Run `lint run` to confirm the issue is gone.",
                    fix.description,
                    write_summary(&result)
                );
                output.issues = vec![issue];
                output.result = Some(result);
                summary
            }
            LintAction::RecordException => {
                let issue = issue(&self.backend.issues(project)?)?;
                let reason = input
                    .reason
                    .as_deref()
                    .map(str::trim)
                    .filter(|reason| !reason.is_empty())
                    .ok_or_else(|| missing("reason", "Say why this case is an exception."))?;
                if reason.chars().count() > 500 {
                    return Err(invalid_request(
                        "reason",
                        "`reason` is at most 500 characters.",
                    ));
                }
                let request = WriteRequest {
                    project_id: project.clone(),
                    operation_id: input.operation_id.clone().ok_or_else(|| {
                        missing(
                            "operationId",
                            "Make a unique operation ID for this exception.",
                        )
                    })?,
                    expect: input.expect.clone().ok_or_else(|| {
                        missing("expect", "Pass the generation and library revision.")
                    })?,
                    ops: vec![Op::RecordException(RecordException {
                        id: None,
                        rule: issue.rule.clone(),
                        scope: ExceptionScope {
                            artboard_id: issue.artboard_id.clone(),
                            node_id: issue.node_id.clone(),
                            component_id: issue.component_id.clone(),
                        },
                        reason: reason.to_owned(),
                        issue_id: Some(issue.id.clone()),
                    })],
                    dry_run: false,
                    label: Some(truncate_chars(&format!("Exception to {}", issue.rule), 80)),
                };
                let result = self.commit(&request, session)?;
                let summary = format!(
                    "Recorded an exception to {}. {}",
                    issue.rule,
                    write_summary(&result)
                );
                output.issues = vec![issue];
                output.result = Some(result);
                summary
            }
        };
        if let Some(checks) = &output.checks {
            let line = format!(
                " Checks: structure {}, shadcn {}, visual {}.",
                check_label(&checks.structure),
                check_label(&checks.shadcn),
                check_label(&checks.visual)
            );
            return answer(&output, format!("{summary}{line}"));
        }
        answer(&output, summary)
    }

    pub(crate) fn history(&self, input: HistoryInput, session: &mut AgentSession) -> Handled {
        let project = &input.project_id;
        let mut output = HistoryOutput {
            entries: Vec::new(),
            next_undo: None,
            next_redo: None,
            result: None,
            next_cursor: None,
        };
        let summary = match input.action {
            HistoryAction::List => {
                let entries: Vec<_> = self
                    .backend
                    .history(project)?
                    .into_iter()
                    .rev()
                    .filter(|entry| {
                        input.artboard_id.as_ref().is_none_or(|artboard| {
                            entry.artboards.contains_key(artboard)
                                || entry.summary.artboard_ids.contains(artboard)
                        })
                    })
                    .filter(|entry| {
                        input
                            .actor_id
                            .as_ref()
                            .is_none_or(|actor| entry.actor.id == *actor)
                    })
                    .collect();
                let total = entries.len();
                let page = paginate(
                    "history",
                    entries,
                    input.cursor.as_deref(),
                    limit(input.limit, 50, 200),
                )?;
                output.entries = page.items;
                output.next_cursor = page.next_cursor;
                format!("{total} change(s), newest first.")
            }
            HistoryAction::Undo | HistoryAction::Redo => {
                let operation_id = input.operation_id.as_ref().ok_or_else(|| {
                    missing(
                        "operationId",
                        "Make a unique operation ID for the undo or redo.",
                    )
                })?;
                let actor = self.actor(session, project)?;
                let result = if input.action == HistoryAction::Undo {
                    self.backend
                        .undo(project, session.session_id(), operation_id, &actor)?
                } else {
                    self.backend
                        .redo(project, session.session_id(), operation_id, &actor)?
                };
                let verb = if input.action == HistoryAction::Undo {
                    "Undone"
                } else {
                    "Redone"
                };
                let summary = format!("{verb}. {}", write_summary(&result));
                output.result = Some(result);
                summary
            }
        };
        let targets = self.backend.undo_targets(project, session.session_id())?;
        output.next_undo = targets.next_undo;
        output.next_redo = targets.next_redo;
        answer(&output, summary)
    }

    pub(crate) fn checkpoint(&self, input: CheckpointInput, session: &mut AgentSession) -> Handled {
        let project = &input.project_id;
        let mut output = CheckpointOutput {
            checkpoints: Vec::new(),
            comparison: None,
            restore_plan: None,
            result: None,
            link: None,
            reclaimed_bytes: None,
            next_cursor: None,
        };
        let checkpoint_id = || {
            input.checkpoint_id.clone().ok_or_else(|| {
                missing(
                    "checkpointId",
                    "Name the checkpoint; `checkpoint list` shows them.",
                )
            })
        };
        let summary = match input.action {
            CheckpointAction::List => {
                let mut checkpoints = self.backend.checkpoints(project)?;
                checkpoints.reverse();
                let total = checkpoints.len();
                let page = paginate("checkpoint", checkpoints, input.cursor.as_deref(), 50)?;
                output.checkpoints = page.items;
                output.next_cursor = page.next_cursor;
                format!("{total} checkpoint(s), newest first.")
            }
            CheckpointAction::Create => {
                let name = input
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .ok_or_else(|| {
                        missing("name", "Name the checkpoint, such as `Billing approved`.")
                    })?;
                if name.chars().count() > 80 {
                    return Err(invalid_request("name", "`name` is at most 80 characters."));
                }
                let actor = self.actor(session, project)?;
                let checkpoint = self.backend.create_checkpoint(
                    &CheckpointRequest {
                        project_id: project,
                        name,
                        note: input.note.as_deref().unwrap_or("").trim(),
                        operation_id: input.operation_id.as_ref(),
                    },
                    &actor,
                )?;
                let link = checkpoint_link(project, &checkpoint.id);
                let summary = format!(
                    "Saved checkpoint \"{}\" as `{}`; it never changes. View it at {link}",
                    checkpoint.name, checkpoint.id
                );
                output.link = Some(link);
                output.checkpoints = vec![checkpoint];
                summary
            }
            CheckpointAction::Get => {
                let id = checkpoint_id()?;
                let checkpoint = self
                    .backend
                    .checkpoints(project)?
                    .into_iter()
                    .find(|checkpoint| checkpoint.id == id)
                    .ok_or_else(|| not_found("checkpoint", id.as_str()))?;
                let link = checkpoint_link(project, &checkpoint.id);
                let summary = format!(
                    "\"{}\" by {}: {link}",
                    checkpoint.name, checkpoint.author.display_name
                );
                output.link = Some(link);
                output.checkpoints = vec![checkpoint];
                summary
            }
            CheckpointAction::Compare => {
                let from = match (&input.from, &input.checkpoint_id) {
                    (Some(from), _) => from.clone(),
                    (None, Some(id)) => VersionRef::Checkpoint(CheckpointVersion {
                        checkpoint_id: id.clone(),
                    }),
                    (None, None) => {
                        return Err(missing(
                            "from",
                            "Name the version to compare from, or a `checkpointId`.",
                        ));
                    }
                };
                let to = input.to.clone().unwrap_or(VersionRef::Current);
                let comparison = self.backend.compare(project, &from, &to)?;
                let summary = format!(
                    "{} artboard(s), {} component(s) and {} variable(s) differ.",
                    comparison.artboards.len(),
                    comparison.components.len(),
                    comparison.variables.len()
                );
                output.comparison = Some(comparison);
                summary
            }
            CheckpointAction::PlanRestore => {
                let plan = self.backend.plan_restore(project, &checkpoint_id()?)?;
                let editors: Vec<&str> = plan
                    .active_editors
                    .iter()
                    .map(|actor| actor.display_name.as_str())
                    .collect();
                let summary = format!(
                    "Restoring changes {} artboard(s) and moves everyone to a new generation. \
                     Active now: {}. To go ahead, call `restore` with expectedGeneration {}.",
                    plan.affected_artboards.len(),
                    if editors.is_empty() {
                        "nobody".to_owned()
                    } else {
                        editors.join(", ")
                    },
                    plan.expected_generation
                );
                output.restore_plan = Some(plan);
                summary
            }
            CheckpointAction::Restore => {
                let id = checkpoint_id()?;
                let expected = input.expected_generation.ok_or_else(|| {
                    missing(
                        "expectedGeneration",
                        "Call `planRestore` first and pass its expectedGeneration.",
                    )
                })?;
                let actor = self.actor(session, project)?;
                let result = self.backend.restore(project, &id, expected, &actor)?;
                let summary = format!(
                    "Restored. The project is now at generation {}; earlier writes in flight will \
                     fail with stale_generation. {}",
                    result.generation,
                    write_summary(&result)
                );
                output.link = Some(result.link.clone());
                output.result = Some(result);
                summary
            }
            CheckpointAction::Recover => {
                let id = checkpoint_id()?;
                let artboard_id = input
                    .artboard_id
                    .as_ref()
                    .ok_or_else(|| missing("artboardId", "Name the artboard to bring back."))?;
                let page_id = input
                    .page_id
                    .as_ref()
                    .ok_or_else(|| missing("pageId", "Name the page to put the copy on."))?;
                let operation_id = input.operation_id.as_ref().ok_or_else(|| {
                    missing("operationId", "Make a unique operation ID for this change.")
                })?;
                let expect = input.expect.as_ref().ok_or_else(|| {
                    missing("expect", "Pass the generation and document revision.")
                })?;
                let actor = self.actor(session, project)?;
                let result = self.backend.recover(
                    &RecoverRequest {
                        project_id: project,
                        checkpoint_id: &id,
                        artboard_id,
                        page_id,
                        mode: input.recover_mode.unwrap_or(RecoverMode::UseCurrentLibrary),
                        operation_id,
                        expect,
                    },
                    &actor,
                )?;
                let summary = format!("Recovered a copy. {}", write_summary(&result));
                output.link = Some(result.link.clone());
                output.result = Some(result);
                summary
            }
            CheckpointAction::Delete => {
                let id = checkpoint_id()?;
                let actor = self.actor(session, project)?;
                let bytes = self.backend.delete_checkpoint(project, &id, &actor)?;
                output.reclaimed_bytes = Some(bytes);
                format!("Deleted checkpoint `{id}`, freeing {bytes} bytes.")
            }
        };
        answer(&output, summary)
    }
}
