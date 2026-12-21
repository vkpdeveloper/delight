//! Reads: the project map, page outlines, bounded subtrees, the library,
//! reference lookups, history and attribution.
//!
//! Every read is one short statement in autocommit mode, so no read holds a
//! transaction open.

use crate::error::{Result, StoreError};
use crate::{Store, from_sql_int, to_sql_int};
use delight_protocol::mcp::{ArtboardSummary, PageOutline};
use delight_protocol::sync::OutlineSnapshot;
use delight_protocol::{
    Actor, ActorId, Artboard, ArtboardId, Asset, ComponentId, ErrorCode, HistoryEntry, Issue,
    Library, Node, NodeId, Page, PageId, Policy, PolicyException, RuleConfig, VariableId,
};
use rusqlite::{OptionalExtension, Params};
use serde::de::DeserializeOwned;
use std::collections::BTreeMap;

/// The deepest subtree read allowed in one call.
pub const MAX_SUBTREE_DEPTH: u32 = 64;

/// One node of a subtree read.
#[derive(Clone, Debug, PartialEq)]
pub struct SubtreeNode {
    pub node: Node,
    /// Levels below the read's root: top-level artboard children are 1; when
    /// reading from a node, that node is 0.
    pub depth: u32,
    /// How many children the node has, read or not.
    pub child_count: u32,
}

/// A bounded subtree: the nodes down to the requested depth, by depth,
/// then parent, then sibling order.
#[derive(Clone, Debug, PartialEq)]
pub struct Subtree {
    pub artboard: Artboard,
    pub nodes: Vec<SubtreeNode>,
    /// Deeper levels exist below the deepest nodes returned.
    pub truncated: bool,
}

/// What kind of record refers to a variable, component or asset.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum UsageKind {
    Node,
    Variable,
    Component,
}

/// One record that refers to a variable, component or asset.
#[derive(Clone, Debug, PartialEq)]
pub struct Usage {
    pub kind: UsageKind,
    /// The referring node, variable or component.
    pub id: String,
    /// For nodes, the artboard they are on.
    pub artboard_id: Option<ArtboardId>,
}

/// A stored font and whether its content is in the file.
#[derive(Clone, Debug, PartialEq)]
pub struct FontStatus {
    pub asset: Asset,
    /// The font file is embedded. Only redistributable fonts are.
    pub embedded: bool,
    /// Restricted, unknown-licence or missing: exports and renders use
    /// `asset.fallbackFamily` instead.
    pub flagged: bool,
}

const SUBTREE_FROM_ARTBOARD: &str = "
WITH RECURSIVE sub (id, depth) AS (
    SELECT r.id, 1 FROM nodes AS r WHERE r.artboard_id = ?1 AND r.parent_id IS NULL
    UNION ALL
    SELECT c.id, sub.depth + 1 FROM sub CROSS JOIN nodes AS c
    WHERE c.parent_id = sub.id AND sub.depth < ?2
)
SELECT m.body, sub.depth, (SELECT count(*) FROM nodes AS k WHERE k.parent_id = m.id)
FROM sub CROSS JOIN nodes AS m
WHERE m.id = sub.id
ORDER BY sub.depth, m.parent_id, m.ord";

const SUBTREE_FROM_NODE: &str = "
WITH RECURSIVE sub (id, depth) AS (
    SELECT r.id, 0 FROM nodes AS r WHERE r.id = ?3 AND r.artboard_id = ?1
    UNION ALL
    SELECT c.id, sub.depth + 1 FROM sub CROSS JOIN nodes AS c
    WHERE c.parent_id = sub.id AND sub.depth < ?2
)
SELECT m.body, sub.depth, (SELECT count(*) FROM nodes AS k WHERE k.parent_id = m.id)
FROM sub CROSS JOIN nodes AS m
WHERE m.id = sub.id
ORDER BY sub.depth, m.parent_id, m.ord";

impl Store {
    /// Runs `sql` and decodes the first column of each row as JSON.
    pub(crate) fn bodies<T: DeserializeOwned, P: Params>(
        &self,
        sql: &str,
        params: P,
    ) -> Result<Vec<T>> {
        let mut stmt = self.conn.prepare_cached(sql)?;
        let texts = stmt
            .query_map(params, |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        texts
            .iter()
            .map(|text| serde_json::from_str(text).map_err(StoreError::from))
            .collect()
    }

    fn body<T: DeserializeOwned, P: Params>(&self, sql: &str, params: P) -> Result<Option<T>> {
        let text: Option<String> = self
            .conn
            .prepare_cached(sql)?
            .query_row(params, |row| row.get(0))
            .optional()?;
        text.map(|text| serde_json::from_str(&text).map_err(StoreError::from))
            .transpose()
    }

    /// Pages in order.
    pub fn pages(&self) -> Result<Vec<Page>> {
        self.bodies("SELECT body FROM pages ORDER BY ord, id", [])
    }

    pub fn page(&self, id: &PageId) -> Result<Option<Page>> {
        self.body("SELECT body FROM pages WHERE id = ?1", [id.as_str()])
    }

    /// Artboards of one page, in order.
    pub fn artboards(&self, page_id: &PageId) -> Result<Vec<Artboard>> {
        self.bodies(
            "SELECT body FROM artboards WHERE page_id = ?1 ORDER BY ord, id",
            [page_id.as_str()],
        )
    }

    pub fn artboard(&self, id: &ArtboardId) -> Result<Option<Artboard>> {
        self.body("SELECT body FROM artboards WHERE id = ?1", [id.as_str()])
    }

    pub fn node(&self, id: &NodeId) -> Result<Option<Node>> {
        self.body("SELECT body FROM nodes WHERE id = ?1", [id.as_str()])
    }

    /// Every node of one artboard, by parent and order.
    pub fn artboard_nodes(&self, id: &ArtboardId) -> Result<Vec<Node>> {
        self.bodies(
            "SELECT body FROM nodes WHERE artboard_id = ?1 ORDER BY parent_id, ord, id",
            [id.as_str()],
        )
    }

    /// How many nodes the project holds.
    pub fn node_count(&self) -> Result<u64> {
        let count: i64 = self
            .conn
            .query_row("SELECT count(*) FROM nodes", [], |row| row.get(0))?;
        Ok(from_sql_int(count))
    }

    /// The project, its pages and every artboard's placement.
    pub fn project_map(&self) -> Result<OutlineSnapshot> {
        Ok(OutlineSnapshot {
            project: self.project()?,
            pages: self.pages()?,
            artboards: self.bodies(
                "SELECT a.body FROM artboards AS a JOIN pages AS p ON p.id = a.page_id
                 ORDER BY p.ord, p.id, a.ord, a.id",
                [],
            )?,
        })
    }

    /// One page and a summary of its artboards.
    pub fn page_outline(&self, page_id: &PageId) -> Result<PageOutline> {
        let page = self.page(page_id)?.ok_or_else(|| {
            StoreError::new(
                ErrorCode::NotFound,
                format!("page `{page_id}` does not exist"),
            )
        })?;
        let artboards = self
            .artboards(page_id)?
            .into_iter()
            .map(|artboard| ArtboardSummary {
                id: artboard.id,
                name: artboard.name,
                width: artboard.width,
                height: artboard.height,
                revision: artboard.revision,
                modes: artboard.modes,
                flow: artboard.flow,
            })
            .collect();
        Ok(PageOutline { page, artboards })
    }

    /// Reads a bounded subtree through the parent index, never scanning the
    /// node table.
    ///
    /// With `root` absent it starts at the artboard's top-level children
    /// (depth 1) and returns `depth` levels; with a root node it returns that
    /// node (depth 0) and `depth` levels below it.
    pub fn subtree(
        &self,
        artboard_id: &ArtboardId,
        root: Option<&NodeId>,
        depth: u32,
    ) -> Result<Subtree> {
        let artboard = self.artboard(artboard_id)?.ok_or_else(|| {
            StoreError::new(
                ErrorCode::NotFound,
                format!("artboard `{artboard_id}` does not exist"),
            )
        })?;
        let depth = depth.min(MAX_SUBTREE_DEPTH);
        let rows: Vec<(String, i64, i64)> = match root {
            None => {
                let depth = i64::from(depth.max(1));
                let mut stmt = self.conn.prepare_cached(SUBTREE_FROM_ARTBOARD)?;
                stmt.query_map(rusqlite::params![artboard_id.as_str(), depth], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
            }
            Some(root) => {
                let mut stmt = self.conn.prepare_cached(SUBTREE_FROM_NODE)?;
                stmt.query_map(
                    rusqlite::params![artboard_id.as_str(), i64::from(depth), root.as_str()],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?
            }
        };
        if let Some(root) = root
            && rows.is_empty()
        {
            return Err(StoreError::new(
                ErrorCode::NotFound,
                format!("node `{root}` is not on artboard `{artboard_id}`"),
            ));
        }
        let max_depth = match root {
            None => depth.max(1),
            Some(_) => depth,
        };
        let mut nodes = Vec::with_capacity(rows.len());
        let mut truncated = false;
        for (body, node_depth, child_count) in rows {
            let node_depth = u32::try_from(node_depth).unwrap_or(0);
            let child_count = u32::try_from(child_count).unwrap_or(u32::MAX);
            truncated |= node_depth == max_depth && child_count > 0;
            nodes.push(SubtreeNode {
                node: serde_json::from_str(&body)?,
                depth: node_depth,
                child_count,
            });
        }
        Ok(Subtree {
            artboard,
            nodes,
            truncated,
        })
    }

    /// SQLite's plan for a subtree read, one line per step. Lets tests and
    /// diagnostics confirm the read walks indexes and scans no node table.
    pub fn subtree_query_plan(
        &self,
        artboard_id: &ArtboardId,
        root: Option<&NodeId>,
        depth: u32,
    ) -> Result<Vec<String>> {
        let depth = i64::from(depth);
        let mut details = Vec::new();
        match root {
            None => {
                let mut stmt = self
                    .conn
                    .prepare(&format!("EXPLAIN QUERY PLAN {SUBTREE_FROM_ARTBOARD}"))?;
                let mut rows = stmt.query(rusqlite::params![artboard_id.as_str(), depth])?;
                while let Some(row) = rows.next()? {
                    details.push(row.get::<_, String>(3)?);
                }
            }
            Some(root) => {
                let mut stmt = self
                    .conn
                    .prepare(&format!("EXPLAIN QUERY PLAN {SUBTREE_FROM_NODE}"))?;
                let mut rows = stmt.query(rusqlite::params![
                    artboard_id.as_str(),
                    depth,
                    root.as_str()
                ])?;
                while let Some(row) = rows.next()? {
                    details.push(row.get::<_, String>(3)?);
                }
            }
        }
        Ok(details)
    }

    /// The whole library at the current library revision.
    pub fn library(&self) -> Result<Library> {
        Ok(Library {
            revision: self.project()?.library_revision,
            collections: self.bodies("SELECT body FROM collections ORDER BY ord, id", [])?,
            variables: self.bodies(
                "SELECT body FROM variables ORDER BY collection_id, name, id",
                [],
            )?,
            components: self.bodies("SELECT body FROM components ORDER BY name, id", [])?,
            assets: self.bodies("SELECT body FROM assets ORDER BY id", [])?,
        })
    }

    /// The enforcement level and rule settings.
    pub fn policy(&self) -> Result<Policy> {
        let enforcement: String = self.conn.query_row(
            "SELECT enforcement FROM policy WHERE singleton = 1",
            [],
            |row| row.get(0),
        )?;
        let rules: Vec<RuleConfig> =
            self.bodies("SELECT body FROM rules ORDER BY position, rule", [])?;
        Ok(Policy {
            enforcement: serde_json::from_value(serde_json::Value::String(enforcement))?,
            rules,
        })
    }

    pub fn exceptions(&self) -> Result<Vec<PolicyException>> {
        self.bodies("SELECT body FROM exceptions ORDER BY rule, id", [])
    }

    /// Issues on one artboard, or every issue.
    pub fn issues(&self, artboard_id: Option<&ArtboardId>) -> Result<Vec<Issue>> {
        match artboard_id {
            Some(id) => self.bodies(
                "SELECT body FROM issues WHERE artboard_id = ?1 ORDER BY id",
                [id.as_str()],
            ),
            None => self.bodies("SELECT body FROM issues ORDER BY id", []),
        }
    }

    /// Every node, variable and component that refers to `target`: a
    /// variable, component or asset ID.
    pub fn usages(&self, target: &str) -> Result<Vec<Usage>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT r.owner_kind, r.owner_id, n.artboard_id
             FROM refs AS r LEFT JOIN nodes AS n ON n.id = r.owner_id
             WHERE r.target_id = ?1
             ORDER BY r.owner_kind, r.owner_id",
        )?;
        let rows = stmt
            .query_map([target], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .map(|(kind, id, artboard)| Usage {
                kind: match kind.as_str() {
                    "variable" => UsageKind::Variable,
                    "component" => UsageKind::Component,
                    _ => UsageKind::Node,
                },
                id,
                artboard_id: artboard.map(ArtboardId),
            })
            .collect())
    }

    /// Layers whose prototype interactions name `target`, a screen or a
    /// layer, by the reference index. A target that was deleted still
    /// finds the links that pointed at it.
    pub fn prototype_links_to(&self, target: &str) -> Result<Vec<NodeId>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT owner_id FROM refs
             WHERE target_id = ?1 AND owner_kind = 'node'
             ORDER BY owner_id",
        )?;
        let ids = stmt
            .query_map([target], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(ids.into_iter().map(NodeId).collect())
    }

    /// Nodes and variables bound to a variable, directly or by alias.
    pub fn variable_usages(&self, id: &VariableId) -> Result<Vec<Usage>> {
        self.usages(id.as_str())
    }

    /// Instances of a component and definitions that allow it in a slot.
    pub fn component_usages(&self, id: &ComponentId) -> Result<Vec<Usage>> {
        self.usages(id.as_str())
    }

    /// How many nodes refer to a component: its instances.
    pub fn instance_count(&self, id: &ComponentId) -> Result<u64> {
        let count: i64 = self
            .conn
            .prepare_cached(
                "SELECT count(*) FROM refs WHERE target_id = ?1 AND owner_kind = 'node'",
            )?
            .query_row([id.as_str()], |row| row.get(0))?;
        Ok(from_sql_int(count))
    }

    /// How many linked instances each component has, counting every node
    /// whose `instance.componentId` names it. Starts from the reference
    /// index, so it reads only the instance layers, not every layer.
    pub fn instance_counts(&self) -> Result<BTreeMap<ComponentId, u64>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT r.target_id, count(*) FROM refs r
             JOIN nodes n ON n.id = r.owner_id
             WHERE r.owner_kind = 'node'
               AND r.target_id >= 'cmp_' AND r.target_id < 'cmp`'
               AND json_extract(n.body, '$.instance.componentId') = r.target_id
             GROUP BY r.target_id",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .map(|(id, count)| (ComponentId(id), from_sql_int(count)))
            .collect())
    }

    /// Every font asset and whether its content is embedded.
    pub fn fonts(&self) -> Result<Vec<FontStatus>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT body, embedded FROM assets WHERE kind = 'font' ORDER BY id")?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.into_iter()
            .map(|(body, embedded)| {
                Ok(FontStatus {
                    asset: serde_json::from_str(&body)?,
                    embedded,
                    flagged: !embedded,
                })
            })
            .collect()
    }

    /// Stored content by SHA-256, live or kept by a checkpoint.
    pub fn content(&self, sha256: &str) -> Result<Option<Vec<u8>>> {
        Ok(self
            .conn
            .prepare_cached("SELECT data FROM blobs WHERE sha256 = ?1")?
            .query_row([sha256], |row| row.get(0))
            .optional()?)
    }

    /// An actor as it was when it wrote.
    pub fn actor(&self, id: &ActorId) -> Result<Option<Actor>> {
        self.body("SELECT body FROM actors WHERE id = ?1", [id.as_str()])
    }

    /// History entries after `after_sequence`, oldest first.
    pub fn history(&self, after_sequence: u64, limit: u32) -> Result<Vec<HistoryEntry>> {
        self.bodies(
            "SELECT body FROM history WHERE sequence > ?1 ORDER BY sequence LIMIT ?2",
            rusqlite::params![to_sql_int(after_sequence)?, i64::from(limit)],
        )
    }

    /// One actor's latest history entries, newest first.
    pub fn history_by_actor(&self, actor_id: &ActorId, limit: u32) -> Result<Vec<HistoryEntry>> {
        self.bodies(
            "SELECT body FROM history WHERE actor_id = ?1 ORDER BY sequence DESC LIMIT ?2",
            rusqlite::params![actor_id.as_str(), i64::from(limit)],
        )
    }

    /// The newest change a person or an agent made, skipping the runtime's
    /// own entries such as automatic checkpoints.
    pub fn last_edit(&self) -> Result<Option<HistoryEntry>> {
        self.body(
            "SELECT body FROM history
             WHERE actor_id NOT IN (SELECT id FROM actors WHERE kind = 'system')
             ORDER BY sequence DESC LIMIT 1",
            [],
        )
    }

    /// How many pages and artboards the project holds.
    pub fn page_and_artboard_counts(&self) -> Result<(u64, u64)> {
        let (pages, artboards): (i64, i64) = self.conn.query_row(
            "SELECT (SELECT count(*) FROM pages), (SELECT count(*) FROM artboards)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok((from_sql_int(pages), from_sql_int(artboards)))
    }

    /// The artboard that stands for the project in a list of projects: on
    /// the first page that has artboards, the one nearest the top left of
    /// the canvas (top first, then left, then layer order).
    pub fn cover_artboard(&self) -> Result<Option<Artboard>> {
        let boards: Vec<Artboard> = self.bodies(
            "SELECT a.body FROM artboards AS a
             WHERE a.page_id = (
               SELECT b.page_id FROM artboards AS b JOIN pages AS p ON p.id = b.page_id
               ORDER BY p.ord, p.id LIMIT 1
             )
             ORDER BY a.ord, a.id",
            [],
        )?;
        Ok(boards.into_iter().reduce(|best, board| {
            let nearer = board
                .y
                .total_cmp(&best.y)
                .then(board.x.total_cmp(&best.x))
                .is_lt();
            if nearer { board } else { best }
        }))
    }
}
