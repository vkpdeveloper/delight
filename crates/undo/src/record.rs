//! The records undo works on, and the fields it compares.
//!
//! Undo compares records field by field rather than as wholes, so an
//! actor's undo puts back only the fields it changed and leaves everyone
//! else's alone. Bookkeeping that every write moves (revisions and
//! "last edited by") is not a field.

use delight_protocol::{
    ActorId, Artboard, ArtboardId, Node, NodeId, Page, PageId, Project, Variable, VariableId,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fmt;

/// Something undo can put back.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Entity {
    /// The project record itself (its name).
    Project,
    Page(PageId),
    Artboard(ArtboardId),
    Node(NodeId),
    Variable(VariableId),
}

impl Entity {
    /// A short word for the kind of thing, for messages.
    pub fn kind_word(&self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::Page(_) => "page",
            Self::Artboard(_) => "artboard",
            Self::Node(_) => "layer",
            Self::Variable(_) => "token",
        }
    }

    /// The ID as a string, or `project` for the project record.
    pub fn id_str(&self) -> &str {
        match self {
            Self::Project => "project",
            Self::Page(id) => id.as_str(),
            Self::Artboard(id) => id.as_str(),
            Self::Node(id) => id.as_str(),
            Self::Variable(id) => id.as_str(),
        }
    }
}

impl fmt::Display for Entity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.kind_word(), self.id_str())
    }
}

/// One record as it was at some moment.
#[derive(Clone, Debug, PartialEq)]
pub enum Record {
    Project(Project),
    Page(Page),
    Artboard(Artboard),
    Node(Node),
    Variable(Variable),
}

/// The fields of a record, by name. Node properties are `props.<key>` and
/// variable values `values.<modeId>`.
pub type Fields = BTreeMap<String, Value>;

impl Record {
    pub fn entity(&self) -> Entity {
        match self {
            Self::Project(_) => Entity::Project,
            Self::Page(page) => Entity::Page(page.id.clone()),
            Self::Artboard(artboard) => Entity::Artboard(artboard.id.clone()),
            Self::Node(node) => Entity::Node(node.id.clone()),
            Self::Variable(variable) => Entity::Variable(variable.id.clone()),
        }
    }

    /// The record's name as people see it.
    pub fn name(&self) -> &str {
        match self {
            Self::Project(project) => &project.name,
            Self::Page(page) => &page.name,
            Self::Artboard(artboard) => &artboard.name,
            Self::Node(node) => &node.name,
            Self::Variable(variable) => &variable.name,
        }
    }

    /// Who last changed it, where the record says.
    pub fn edited_by(&self) -> Option<&ActorId> {
        match self {
            Self::Artboard(artboard) => artboard.last_edited_by.as_ref(),
            Self::Node(node) => node.last_edited_by.as_ref(),
            _ => None,
        }
    }

    /// Every field undo compares, without bookkeeping.
    pub fn fields(&self) -> Fields {
        let mut fields = Fields::new();
        let mut put = |name: &str, value: Value| {
            fields.insert(name.to_owned(), value);
        };
        match self {
            Self::Project(project) => put("name", json!(project.name)),
            Self::Page(page) => {
                put("name", json!(page.name));
                put("order", json!(page.order));
            }
            Self::Artboard(artboard) => {
                put("page", json!(artboard.page_id));
                put("order", json!(artboard.order));
                put("name", json!(artboard.name));
                put("x", json!(artboard.x));
                put("y", json!(artboard.y));
                put("width", json!(artboard.width));
                put("height", json!(artboard.height));
                put("modes", to_value(&artboard.modes));
                put("locked", json!(artboard.locked));
                put("flow", to_value(&artboard.flow));
            }
            Self::Node(node) => {
                put("artboard", json!(node.artboard_id));
                put("parent", json!(node.parent_id));
                put("order", json!(node.order));
                put("kind", to_value(&node.kind));
                put("name", json!(node.name));
                put("visible", json!(node.visible));
                put("locked", json!(node.locked));
                put("instance", to_value(&node.instance));
                put("slot", json!(node.slot));
                put("interactions", to_value(&node.interactions));
                for (key, value) in &node.props {
                    put(&format!("props.{}", key.as_str()), to_value(value));
                }
            }
            Self::Variable(variable) => {
                put("collection", json!(variable.collection_id));
                put("name", json!(variable.name));
                put("type", to_value(&variable.value_type));
                put("tier", to_value(&variable.tier));
                put("cssName", json!(variable.css_name));
                put("description", json!(variable.description));
                for (mode, value) in &variable.values {
                    put(&format!("values.{}", mode.as_str()), to_value(value));
                }
            }
        }
        fields
    }

    /// Whether two records of the same thing differ in any field.
    pub fn differs(&self, other: &Record) -> bool {
        self.fields() != other.fields()
    }
}

fn to_value<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

/// How a field reads in a message: `background` for `props.background`,
/// `its place` for `parent` or `order`.
pub fn describe_field(field: &str) -> String {
    if let Some(key) = field.strip_prefix("props.") {
        return key.to_owned();
    }
    if field.strip_prefix("values.").is_some() {
        return "a mode's value".to_owned();
    }
    match field {
        "parent" | "order" | "page" | "artboard" => "its place".to_owned(),
        "exists" => "whether it exists".to_owned(),
        "cssName" => "CSS name".to_owned(),
        "interactions" => "its prototype interactions".to_owned(),
        "flow" => "its prototype flow".to_owned(),
        other => other.to_owned(),
    }
}
