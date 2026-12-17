//! Design links.
//!
//! A link names a project and optionally a page, artboard, nodes and a
//! checkpoint: `/p/<project>?page=<page>&artboard=<artboard>&node=<n1>,<n2>&checkpoint=<cp>`.
//! Links carry stable IDs only and never grant access by themselves. Opening
//! one locates the target and fits it in view; a deleted target falls back
//! to its nearest surviving parent with an explanation.

use crate::ids::{ArtboardId, CheckpointId, NodeId, PageId, ProjectId};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DesignLink {
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default)]
    pub node_ids: Vec<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<CheckpointId>,
}

impl DesignLink {
    pub fn project(project_id: ProjectId) -> Self {
        Self {
            project_id,
            page_id: None,
            artboard_id: None,
            node_ids: Vec::new(),
            checkpoint_id: None,
        }
    }

    /// The path and query, to append to the runtime's base URL.
    pub fn to_path(&self) -> String {
        let mut query = Vec::new();
        if let Some(page) = &self.page_id {
            query.push(format!("page={page}"));
        }
        if let Some(artboard) = &self.artboard_id {
            query.push(format!("artboard={artboard}"));
        }
        if !self.node_ids.is_empty() {
            let nodes: Vec<&str> = self.node_ids.iter().map(NodeId::as_str).collect();
            query.push(format!("node={}", nodes.join(",")));
        }
        if let Some(checkpoint) = &self.checkpoint_id {
            query.push(format!("checkpoint={checkpoint}"));
        }
        let mut path = format!("/p/{}", self.project_id);
        if !query.is_empty() {
            path.push('?');
            path.push_str(&query.join("&"));
        }
        path
    }

    /// Parses a path such as `/p/prj_...?artboard=ab_...&node=n_...`, or a
    /// full URL ending in one. Unknown query keys are ignored; malformed IDs
    /// are rejected.
    pub fn parse(link: &str) -> Option<Self> {
        let start = link.find("/p/")?;
        let rest = &link[start + 3..];
        let (project, query) = rest.split_once('?').unwrap_or((rest, ""));
        let project = project.trim_end_matches('/');
        let mut parsed = Self::project(ProjectId::parse(project).ok()?);
        for pair in query.split('&').filter(|pair| !pair.is_empty()) {
            let (key, value) = pair.split_once('=')?;
            match key {
                "page" => parsed.page_id = Some(PageId::parse(value).ok()?),
                "artboard" => parsed.artboard_id = Some(ArtboardId::parse(value).ok()?),
                "node" => {
                    parsed.node_ids = value
                        .split(',')
                        .map(NodeId::parse)
                        .collect::<Result<_, _>>()
                        .ok()?;
                }
                "checkpoint" => parsed.checkpoint_id = Some(CheckpointId::parse(value).ok()?),
                _ => {}
            }
        }
        Some(parsed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        let link = DesignLink {
            project_id: ProjectId("prj_0193f2a4c1d27b3e".into()),
            page_id: Some(PageId("pg_0193f2a4c1d27b3e".into())),
            artboard_id: Some(ArtboardId("ab_0193f2a4c1d27b3e".into())),
            node_ids: vec![
                NodeId("n_0193f2a4c1d27b3e".into()),
                NodeId("n_0193f2a4c1d27b3f".into()),
            ],
            checkpoint_id: None,
        };
        let path = link.to_path();
        assert_eq!(
            path,
            "/p/prj_0193f2a4c1d27b3e?page=pg_0193f2a4c1d27b3e&artboard=ab_0193f2a4c1d27b3e&node=n_0193f2a4c1d27b3e,n_0193f2a4c1d27b3f"
        );
        assert_eq!(DesignLink::parse(&path), Some(link.clone()));
        assert_eq!(
            DesignLink::parse(&format!("http://127.0.0.1:7410{path}")),
            Some(link)
        );
        assert_eq!(DesignLink::parse("/p/nope"), None);
    }
}
