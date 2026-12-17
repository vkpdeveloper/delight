//! An in-memory stand-in for the document engine.
//!
//! It keeps a simple node tree per project so the runtime's queues, MCP tools,
//! live patches and load checks can run before the SQLite storage and write
//! engine land. Changes survive closing and reopening a project inside one
//! process, but not a restart. Files it creates hold only a small JSON marker.

use super::{Call, Document, Engine, Outcome, Patch, ProjectInfo, Scope};
use crate::{
    error::{Error, ErrorCode, Result},
    util::{lock, new_id},
};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    hash::{DefaultHasher, Hash, Hasher},
    io::Write as _,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const MARKER: &str = "delight-memory-stand-in";
const MAX_OPS: usize = 2000;
const MAX_RECEIPTS: usize = 10_000;

#[derive(Default)]
pub struct MemoryEngine {
    docs: Arc<Mutex<HashMap<PathBuf, State>>>,
}

impl MemoryEngine {
    pub fn new() -> Self {
        Self::default()
    }
}

impl Engine for MemoryEngine {
    fn name(&self) -> &'static str {
        "memory stand-in"
    }

    fn durable(&self) -> bool {
        false
    }

    fn peek(&self, path: &Path) -> Option<ProjectInfo> {
        if let Some(state) = lock(&self.docs).get(path) {
            return Some(state.info());
        }
        let bytes = std::fs::read(path).ok()?;
        let header: Value = serde_json::from_slice(&bytes).ok()?;
        if header.get("format").and_then(Value::as_str) != Some(MARKER) {
            return None;
        }
        Some(ProjectInfo {
            id: header.get("id")?.as_str()?.to_string(),
            name: header.get("name")?.as_str()?.to_string(),
            revision: 0,
            library_revision: 0,
            generation: 1,
        })
    }

    fn create(&self, path: &Path, name: &str) -> Result<Box<dyn Document>> {
        let state = State::new(new_id("prj"), name.to_string());
        let header = json!({ "format": MARKER, "id": state.id, "name": state.name });
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|e| Error::io(e, "The project file"))?;
        file.write_all(header.to_string().as_bytes())
            .map_err(|e| Error::io(e, "The project file"))?;
        Ok(Box::new(MemoryDocument {
            path: path.to_path_buf(),
            docs: self.docs.clone(),
            state,
        }))
    }

    fn open(&self, path: &Path) -> Result<Box<dyn Document>> {
        if let Some(state) = lock(&self.docs).remove(path) {
            return Ok(Box::new(MemoryDocument {
                path: path.to_path_buf(),
                docs: self.docs.clone(),
                state,
            }));
        }
        let bytes = std::fs::read(path).map_err(|e| Error::io(e, "The project file"))?;
        let header: Value = serde_json::from_slice(&bytes).map_err(|_| unsupported())?;
        if header.get("format").and_then(Value::as_str) != Some(MARKER) {
            return Err(unsupported());
        }
        let id = header.get("id").and_then(Value::as_str).unwrap_or_default();
        let name = header
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let id = if id.is_empty() {
            new_id("prj")
        } else {
            id.to_string()
        };
        Ok(Box::new(MemoryDocument {
            path: path.to_path_buf(),
            docs: self.docs.clone(),
            state: State::new(id, name.to_string()),
        }))
    }
}

fn unsupported() -> Error {
    Error::new(
        ErrorCode::UnsupportedFormat,
        "This build runs the in-memory stand-in engine, which can't open this file.",
    )
}

fn invalid(message: impl Into<String>) -> Error {
    Error::invalid(message)
}

fn not_found(id: &str) -> Error {
    Error::new(ErrorCode::NotFound, format!("Node {id} doesn't exist.")).with_details(
        json!({ "node": id, "nextStep": "Read the artboard again to get current node IDs." }),
    )
}

#[derive(Clone)]
struct Node {
    parent: Option<String>,
    kind: String,
    name: String,
    props: Value,
    children: Vec<String>,
}

struct State {
    id: String,
    name: String,
    revision: u64,
    library_revision: u64,
    generation: u64,
    nodes: HashMap<String, Node>,
    roots: Vec<String>,
    artboard_revisions: HashMap<String, u64>,
    receipts: HashMap<String, (u64, Value)>,
    receipt_order: VecDeque<String>,
}

#[derive(Default)]
struct Tx {
    prev: HashMap<String, Option<Node>>,
    prev_roots: Option<Vec<String>>,
    created: Vec<String>,
    artboards: BTreeSet<String>,
}

impl Tx {
    fn touch(&mut self, nodes: &HashMap<String, Node>, id: &str) {
        if !self.prev.contains_key(id) {
            self.prev.insert(id.to_string(), nodes.get(id).cloned());
        }
    }

    fn touch_roots(&mut self, roots: &[String]) {
        if self.prev_roots.is_none() {
            self.prev_roots = Some(roots.to_vec());
        }
    }
}

impl State {
    fn new(id: String, name: String) -> Self {
        Self {
            id,
            name,
            revision: 0,
            library_revision: 0,
            generation: 1,
            nodes: HashMap::new(),
            roots: Vec::new(),
            artboard_revisions: HashMap::new(),
            receipts: HashMap::new(),
            receipt_order: VecDeque::new(),
        }
    }

    fn info(&self) -> ProjectInfo {
        ProjectInfo {
            id: self.id.clone(),
            name: self.name.clone(),
            revision: self.revision,
            library_revision: self.library_revision,
            generation: self.generation,
        }
    }

    fn artboard_of(&self, id: &str) -> String {
        let mut current = id.to_string();
        while let Some(parent) = self.nodes.get(&current).and_then(|n| n.parent.clone()) {
            current = parent;
        }
        current
    }

    fn is_within(&self, id: &str, ancestor: &str) -> bool {
        let mut current = Some(id.to_string());
        while let Some(node) = current {
            if node == ancestor {
                return true;
            }
            current = self.nodes.get(&node).and_then(|n| n.parent.clone());
        }
        false
    }

    fn scope_revision(&self, scope: &Scope) -> Result<u64> {
        match scope {
            Scope::Artboard(id) => self
                .artboard_revisions
                .get(id)
                .copied()
                .ok_or_else(|| not_found(id)),
            Scope::Library => Ok(self.library_revision),
            Scope::Project | Scope::Page(_) => Ok(self.revision),
        }
    }

    fn check_scope(&self, scope: &Scope, id: &str) -> Result<()> {
        match scope {
            Scope::Artboard(artboard) if self.artboard_of(id) != *artboard => Err(Error::new(
                ErrorCode::Forbidden,
                format!("Node {id} is outside artboard {artboard}, the scope of this write."),
            )),
            Scope::Library => Err(Error::new(
                ErrorCode::Forbidden,
                "Library changes go through the tokens and components tools.",
            )),
            _ => Ok(()),
        }
    }

    fn rollback(&mut self, tx: Tx) {
        for (id, prev) in tx.prev {
            match prev {
                Some(node) => {
                    self.nodes.insert(id, node);
                }
                None => {
                    self.nodes.remove(&id);
                }
            }
        }
        if let Some(roots) = tx.prev_roots {
            self.roots = roots;
        }
    }

    fn insert_child(&mut self, tx: &mut Tx, parent: Option<&str>, id: &str, index: Option<usize>) {
        match parent {
            Some(parent) => {
                tx.touch(&self.nodes, parent);
                if let Some(node) = self.nodes.get_mut(parent) {
                    let at = index
                        .unwrap_or(node.children.len())
                        .min(node.children.len());
                    node.children.insert(at, id.to_string());
                }
            }
            None => {
                tx.touch_roots(&self.roots);
                let at = index.unwrap_or(self.roots.len()).min(self.roots.len());
                self.roots.insert(at, id.to_string());
            }
        }
    }

    fn detach(&mut self, tx: &mut Tx, id: &str) {
        let parent = self.nodes.get(id).and_then(|n| n.parent.clone());
        match parent {
            Some(parent) => {
                tx.touch(&self.nodes, &parent);
                if let Some(node) = self.nodes.get_mut(&parent) {
                    node.children.retain(|c| c != id);
                }
            }
            None => {
                tx.touch_roots(&self.roots);
                self.roots.retain(|r| r != id);
            }
        }
    }

    fn apply(&mut self, tx: &mut Tx, scope: &Scope, op: &Value) -> Result<Value> {
        let kind = op.get("op").and_then(Value::as_str).ok_or_else(|| {
            invalid("Each op needs an \"op\" field: insert, patch, move or delete.")
        })?;
        let index = op.get("index").and_then(Value::as_u64).map(|i| i as usize);
        match kind {
            "insert" => {
                let parent = op.get("parent").and_then(Value::as_str);
                let node = op
                    .get("node")
                    .and_then(Value::as_object)
                    .ok_or_else(|| invalid("insert needs a \"node\" object."))?;
                let id = match node.get("id").and_then(Value::as_str) {
                    Some(id) => {
                        if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
                            return Err(invalid(format!("\"{id}\" isn't a usable node ID.")));
                        }
                        if self.nodes.contains_key(id) {
                            return Err(Error::new(
                                ErrorCode::Conflict,
                                format!("A node with ID {id} already exists."),
                            ));
                        }
                        id.to_string()
                    }
                    None => new_id("n"),
                };
                let props = node.get("props").cloned().unwrap_or_else(|| json!({}));
                if !props.is_object() {
                    return Err(invalid("A node's props must be an object."));
                }
                let node_kind = node.get("kind").and_then(Value::as_str).unwrap_or("frame");
                let name = node
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(node_kind);
                match parent {
                    Some(parent) => {
                        if !self.nodes.contains_key(parent) {
                            return Err(not_found(parent));
                        }
                        self.check_scope(scope, parent)?;
                    }
                    None => {
                        if matches!(scope, Scope::Artboard(_) | Scope::Library) {
                            return Err(Error::new(
                                ErrorCode::Forbidden,
                                "New artboards need a page or project scope.",
                            ));
                        }
                    }
                }
                tx.touch(&self.nodes, &id);
                self.nodes.insert(
                    id.clone(),
                    Node {
                        parent: parent.map(str::to_string),
                        kind: node_kind.to_string(),
                        name: name.to_string(),
                        props: props.clone(),
                        children: Vec::new(),
                    },
                );
                self.insert_child(tx, parent, &id, index);
                tx.created.push(id.clone());
                tx.artboards.insert(self.artboard_of(&id));
                Ok(json!({
                    "op": "insert",
                    "id": id,
                    "parent": parent,
                    "index": index,
                    "node": { "kind": node_kind, "name": name, "props": props },
                }))
            }
            "patch" => {
                let id = op
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid("patch needs an \"id\"."))?;
                if !self.nodes.contains_key(id) {
                    return Err(not_found(id));
                }
                self.check_scope(scope, id)?;
                let props = op.get("props").cloned().unwrap_or_else(|| json!({}));
                let Value::Object(changes) = &props else {
                    return Err(invalid("patch props must be an object."));
                };
                let name = op.get("name").and_then(Value::as_str);
                tx.touch(&self.nodes, id);
                if let Some(node) = self.nodes.get_mut(id) {
                    if let Value::Object(current) = &mut node.props {
                        merge(current, changes);
                    }
                    if let Some(name) = name {
                        node.name = name.to_string();
                    }
                }
                tx.artboards.insert(self.artboard_of(id));
                Ok(json!({ "op": "patch", "id": id, "props": props, "name": name }))
            }
            "move" => {
                let id = op
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid("move needs an \"id\"."))?;
                if !self.nodes.contains_key(id) {
                    return Err(not_found(id));
                }
                self.check_scope(scope, id)?;
                let parent = op.get("parent").and_then(Value::as_str);
                if let Some(parent) = parent {
                    if !self.nodes.contains_key(parent) {
                        return Err(not_found(parent));
                    }
                    self.check_scope(scope, parent)?;
                    if self.is_within(parent, id) {
                        return Err(invalid("A node can't move inside itself."));
                    }
                } else if matches!(scope, Scope::Artboard(_)) {
                    return Err(Error::new(
                        ErrorCode::Forbidden,
                        "Moving a node out to the canvas needs a page or project scope.",
                    ));
                }
                tx.artboards.insert(self.artboard_of(id));
                self.detach(tx, id);
                tx.touch(&self.nodes, id);
                if let Some(node) = self.nodes.get_mut(id) {
                    node.parent = parent.map(str::to_string);
                }
                self.insert_child(tx, parent, id, index);
                tx.artboards.insert(self.artboard_of(id));
                Ok(json!({ "op": "move", "id": id, "parent": parent, "index": index }))
            }
            "delete" => {
                let id = op
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid("delete needs an \"id\"."))?;
                if !self.nodes.contains_key(id) {
                    return Err(not_found(id));
                }
                self.check_scope(scope, id)?;
                tx.artboards.insert(self.artboard_of(id));
                self.detach(tx, id);
                let mut stack = vec![id.to_string()];
                while let Some(current) = stack.pop() {
                    tx.touch(&self.nodes, &current);
                    if let Some(node) = self.nodes.remove(&current) {
                        stack.extend(node.children);
                    }
                }
                Ok(json!({ "op": "delete", "id": id }))
            }
            other => Err(invalid(format!(
                "Unknown op \"{other}\". Use insert, patch, move or delete."
            ))),
        }
    }

    fn write(&mut self, call: &Call) -> Result<Outcome> {
        let args = &call.args;
        let operation_id = call.operation_id.clone().unwrap_or_default();
        let fingerprint = fingerprint(args);
        if let Some((seen, value)) = self.receipts.get(&operation_id) {
            if *seen == fingerprint {
                let mut value = value.clone();
                value["replayed"] = json!(true);
                return Ok(Outcome {
                    value,
                    patches: Vec::new(),
                });
            }
            return Err(Error::new(
                ErrorCode::OperationIdReused,
                "This operationId was already used for a different change. Use a new one.",
            ));
        }
        let scope = call.scope.clone().unwrap_or(Scope::Project);
        let current = self.scope_revision(&scope)?;
        if let Some(expected) = args.get("revision").and_then(Value::as_u64)
            && expected != current
        {
            return Err(Error::new(
                ErrorCode::StaleRevision,
                format!("{scope} is at revision {current}, not {expected}. Nothing was changed."),
            )
            .with_details(json!({
                "scope": scope,
                "currentRevision": current,
                "nextStep": "Read the scope again, reapply your change to the current content and retry with the new revision.",
            })));
        }
        let ops = args
            .get("ops")
            .and_then(Value::as_array)
            .ok_or_else(|| invalid("write needs an \"ops\" array."))?;
        if ops.is_empty() || ops.len() > MAX_OPS {
            return Err(invalid(format!(
                "Send between 1 and {MAX_OPS} ops in one write."
            )));
        }
        let dry_run = args.get("dryRun").and_then(Value::as_bool).unwrap_or(false);

        let mut tx = Tx::default();
        let mut applied = Vec::with_capacity(ops.len());
        for (index, op) in ops.iter().enumerate() {
            match self.apply(&mut tx, &scope, op) {
                Ok(done) => applied.push(done),
                Err(mut err) => {
                    self.rollback(tx);
                    let mut details = match err.details.take() {
                        Some(Value::Object(map)) => map,
                        _ => Map::new(),
                    };
                    details.insert("failedOp".into(), json!(index));
                    details.insert("revision".into(), json!(current));
                    details.entry("nextStep").or_insert_with(|| {
                        json!("Fix this op and send the whole batch again. Nothing was changed.")
                    });
                    return Err(err.with_details(Value::Object(details)));
                }
            }
        }

        if dry_run {
            let affected: Vec<String> = tx.artboards.iter().cloned().collect();
            let created = tx.created.len();
            self.rollback(tx);
            return Ok(Outcome {
                value: json!({
                    "dryRun": true,
                    "scope": scope,
                    "revision": current,
                    "wouldCreate": created,
                    "affectedArtboards": affected,
                }),
                patches: Vec::new(),
            });
        }

        self.revision += 1;
        for artboard in &tx.artboards {
            if self.nodes.contains_key(artboard) {
                *self.artboard_revisions.entry(artboard.clone()).or_insert(0) += 1;
            } else {
                self.artboard_revisions.remove(artboard);
            }
        }
        let revision = match &scope {
            Scope::Artboard(id) => self
                .artboard_revisions
                .get(id)
                .copied()
                .unwrap_or(self.revision),
            Scope::Library => self.library_revision,
            _ => self.revision,
        };
        let value = json!({
            "project": self.id,
            "scope": scope,
            "revision": revision,
            "projectRevision": self.revision,
            "libraryRevision": self.library_revision,
            "operationId": operation_id,
            "created": tx.created,
            "artboards": tx.artboards.iter().map(|id| json!({
                "id": id,
                "revision": self.artboard_revisions.get(id),
            })).collect::<Vec<_>>(),
            "checks": { "structure": "passed", "shadcn": "unavailable", "visual": "unavailable" },
        });
        if self.receipts.len() >= MAX_RECEIPTS
            && let Some(oldest) = self.receipt_order.pop_front()
        {
            self.receipts.remove(&oldest);
        }
        self.receipts
            .insert(operation_id.clone(), (fingerprint, value.clone()));
        self.receipt_order.push_back(operation_id);
        let patch = Patch {
            scope,
            revision,
            body: json!({ "ops": applied }),
        };
        Ok(Outcome {
            value,
            patches: vec![patch],
        })
    }

    fn render(&self, id: &str, depth: usize, budget: &mut usize, truncated: &mut bool) -> Value {
        let Some(node) = self.nodes.get(id) else {
            return Value::Null;
        };
        *budget = budget.saturating_sub(1);
        let mut out = json!({
            "id": id,
            "kind": node.kind,
            "name": node.name,
            "props": node.props,
        });
        if depth == 0 || *budget == 0 {
            if !node.children.is_empty() {
                out["childCount"] = json!(node.children.len());
                *truncated = true;
            }
            return out;
        }
        let mut children = Vec::with_capacity(node.children.len());
        for child in &node.children {
            if *budget == 0 {
                *truncated = true;
                break;
            }
            children.push(self.render(child, depth - 1, budget, truncated));
        }
        out["children"] = Value::Array(children);
        out
    }

    fn read(&self, args: &Value) -> Result<Value> {
        let depth = args
            .get("depth")
            .and_then(Value::as_u64)
            .unwrap_or(3)
            .min(32) as usize;
        let mut budget = args
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(500)
            .clamp(1, 5000) as usize;
        let mut truncated = false;
        let root = args
            .get("node")
            .or_else(|| args.get("artboard"))
            .and_then(Value::as_str);
        let nodes = match root {
            Some(id) => {
                if !self.nodes.contains_key(id) {
                    return Err(not_found(id));
                }
                vec![self.render(id, depth, &mut budget, &mut truncated)]
            }
            None => {
                let mut out = Vec::new();
                for id in &self.roots {
                    if budget == 0 {
                        truncated = true;
                        break;
                    }
                    out.push(self.render(id, depth, &mut budget, &mut truncated));
                }
                out
            }
        };
        let artboard = root.map(|id| self.artboard_of(id));
        Ok(json!({
            "project": self.id,
            "projectRevision": self.revision,
            "artboard": artboard,
            "revision": artboard.as_ref().and_then(|a| self.artboard_revisions.get(a)),
            "nodes": nodes,
            "truncated": truncated,
        }))
    }

    fn find(&self, args: &Value) -> Result<Value> {
        let query = args
            .get("query")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_lowercase();
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(50)
            .clamp(1, 500) as usize;
        let offset: usize = args
            .get("cursor")
            .and_then(Value::as_str)
            .and_then(|c| c.parse().ok())
            .unwrap_or(0);
        let mut ids: Vec<&String> = self
            .nodes
            .iter()
            .filter(|(_, node)| {
                query.is_empty()
                    || node.name.to_lowercase().contains(&query)
                    || node
                        .props
                        .get("text")
                        .and_then(Value::as_str)
                        .is_some_and(|t| t.to_lowercase().contains(&query))
            })
            .map(|(id, _)| id)
            .collect();
        ids.sort();
        let total = ids.len();
        let results: Vec<Value> = ids
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|id| {
                let node = &self.nodes[id];
                json!({ "id": id, "kind": node.kind, "name": node.name, "artboard": self.artboard_of(id) })
            })
            .collect();
        let next = offset + results.len();
        Ok(json!({
            "results": results,
            "total": total,
            "nextCursor": if next < total { Some(next.to_string()) } else { None },
        }))
    }

    fn context(&self) -> Value {
        let artboards: Vec<Value> = self
            .roots
            .iter()
            .take(200)
            .filter_map(|id| {
                let node = self.nodes.get(id)?;
                Some(json!({
                    "id": id,
                    "name": node.name,
                    "revision": self.artboard_revisions.get(id),
                    "children": node.children.len(),
                }))
            })
            .collect();
        json!({
            "project": self.info(),
            "artboards": artboards,
            "moreArtboards": self.roots.len().saturating_sub(200),
            "nodeCount": self.nodes.len(),
            "rules": [],
            "modes": [],
            "components": [],
            "engine": "memory stand-in: changes are lost when the server stops, and the library, checks and history aren't available yet",
        })
    }
}

fn merge(target: &mut Map<String, Value>, changes: &Map<String, Value>) {
    for (key, value) in changes {
        if value.is_null() {
            target.remove(key);
        } else {
            target.insert(key.clone(), value.clone());
        }
    }
}

fn fingerprint(args: &Value) -> u64 {
    let mut hasher = DefaultHasher::new();
    args.to_string().hash(&mut hasher);
    hasher.finish()
}

pub struct MemoryDocument {
    path: PathBuf,
    docs: Arc<Mutex<HashMap<PathBuf, State>>>,
    state: State,
}

impl Document for MemoryDocument {
    fn info(&self) -> ProjectInfo {
        self.state.info()
    }

    fn call(&mut self, call: &Call) -> Result<Outcome> {
        let value = match call.tool.as_str() {
            "write" => return self.state.write(call),
            "read" => self.state.read(&call.args)?,
            "find" => self.state.find(&call.args)?,
            "context" => self.state.context(),
            other => {
                return Err(Error::new(
                    ErrorCode::NotImplemented,
                    format!(
                        "The {other} tool needs the document engine, which isn't part of this build yet."
                    ),
                ));
            }
        };
        Ok(Outcome {
            value,
            patches: Vec::new(),
        })
    }

    fn memory_bytes(&self) -> usize {
        4096 + self.state.nodes.len() * 320 + self.state.receipts.len() * 256
    }

    fn close(self: Box<Self>) -> Result<()> {
        let MemoryDocument { path, docs, state } = *self;
        lock(&docs).insert(path, state);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{Caller, CallerKind};

    fn caller() -> Caller {
        Caller {
            kind: CallerKind::Agent,
            id: "agt_test".into(),
            name: "Test".into(),
            label: "Test Agent".into(),
            color: "#000000".into(),
            client: None,
            client_label: None,
            client_name: None,
            model: None,
            reasoning: None,
            session: "s".into(),
        }
    }

    fn write(
        doc: &mut dyn Document,
        scope: &str,
        revision: u64,
        op_id: &str,
        ops: Value,
    ) -> Result<Outcome> {
        let args =
            json!({ "scope": scope, "revision": revision, "operationId": op_id, "ops": ops });
        doc.call(&Call {
            tool: "write".into(),
            args,
            caller: caller(),
            mutating: true,
            scope: Scope::parse_str(scope),
            operation_id: Some(op_id.into()),
        })
    }

    #[test]
    fn failed_batch_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let engine = MemoryEngine::new();
        let mut doc = engine.create(&dir.path().join("a.delight"), "A").unwrap();
        let out = write(
            doc.as_mut(),
            "project",
            0,
            "op1",
            json!([{ "op": "insert", "node": { "id": "ab", "kind": "artboard" } }]),
        )
        .unwrap();
        assert_eq!(out.value["revision"], 1);
        let err = write(
            doc.as_mut(),
            "artboard:ab",
            1,
            "op2",
            json!([
                { "op": "insert", "parent": "ab", "node": { "id": "t1", "kind": "text" } },
                { "op": "patch", "id": "missing", "props": {} }
            ]),
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::NotFound);
        assert_eq!(doc.info().revision, 1);
        let read = doc
            .call(&Call {
                tool: "read".into(),
                args: json!({ "node": "ab" }),
                caller: caller(),
                mutating: false,
                scope: None,
                operation_id: None,
            })
            .unwrap();
        assert_eq!(read.value["nodes"][0]["children"], json!([]));
    }

    #[test]
    fn scope_and_revision_are_enforced() {
        let dir = tempfile::tempdir().unwrap();
        let engine = MemoryEngine::new();
        let mut doc = engine.create(&dir.path().join("b.delight"), "B").unwrap();
        write(
            doc.as_mut(),
            "project",
            0,
            "op1",
            json!([
                { "op": "insert", "node": { "id": "a1", "kind": "artboard" } },
                { "op": "insert", "node": { "id": "a2", "kind": "artboard" } }
            ]),
        )
        .unwrap();
        let err = write(
            doc.as_mut(),
            "artboard:a1",
            1,
            "op2",
            json!([{ "op": "insert", "parent": "a2", "node": { "kind": "text" } }]),
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::Forbidden);
        let err = write(
            doc.as_mut(),
            "artboard:a1",
            7,
            "op3",
            json!([{ "op": "insert", "parent": "a1", "node": { "kind": "text" } }]),
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::StaleRevision);
        let ok = write(
            doc.as_mut(),
            "artboard:a1",
            1,
            "op4",
            json!([{ "op": "insert", "parent": "a1", "node": { "kind": "text" } }]),
        )
        .unwrap();
        assert_eq!(ok.value["revision"], 2);
        assert_eq!(ok.patches.len(), 1);
    }

    #[test]
    fn retries_with_the_same_operation_id_replay() {
        let dir = tempfile::tempdir().unwrap();
        let engine = MemoryEngine::new();
        let path = dir.path().join("c.delight");
        let mut doc = engine.create(&path, "C").unwrap();
        let ops = json!([{ "op": "insert", "node": { "id": "a", "kind": "artboard" } }]);
        let first = write(doc.as_mut(), "project", 0, "same", ops.clone()).unwrap();
        let again = write(doc.as_mut(), "project", 0, "same", ops).unwrap();
        assert_eq!(again.value["revision"], first.value["revision"]);
        assert_eq!(again.value["replayed"], true);
        assert!(again.patches.is_empty());
        let err = write(
            doc.as_mut(),
            "project",
            1,
            "same",
            json!([{ "op": "delete", "id": "a" }]),
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::OperationIdReused);
        doc.close().unwrap();
        let reopened = engine.open(&path).unwrap();
        assert_eq!(reopened.info().revision, 1);
    }
}
