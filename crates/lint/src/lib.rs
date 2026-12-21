//! Delight's design lint: rules on changed nodes and markup (prototype
//! interactions included), fixes the issue list can apply as ops, the issue lifecycle (stale runs, exceptions,
//! root-cause groups) and the adapter that runs the official `@shadcn/lint`.
//!
//! Every finding is a [`delight_protocol::Issue`], so people and agents read
//! one list. The crate checks; it never writes. The engine decides what a
//! finding blocks, using [`status`] to turn findings into check statuses and
//! the `strict` gate.
//!
//! The entry point is [`LintContext`]:
//!
//! ```
//! use delight_lint::LintContext;
//! use delight_protocol::{ActorId, Library, ProjectId};
//!
//! let library = Library {
//!     revision: 0,
//!     collections: Vec::new(),
//!     variables: Vec::new(),
//!     components: Vec::new(),
//!     assets: Vec::new(),
//! };
//! let ctx = LintContext::new(
//!     ProjectId::generate(),
//!     &library,
//!     ActorId::generate(),
//!     "2026-01-01T00:00:00Z",
//! );
//! assert!(ctx.lint_definitions(None).is_empty());
//! ```

pub mod classes;
pub mod color;
pub mod fixes;
pub mod index;
pub mod lifecycle;
pub mod markup;
pub mod policy;
mod rules;
pub mod shadcn;
pub mod status;

pub use classes::{BuiltinClasses, ClassGroup, ClassInfo, ClassResolver, ClassValue};
pub use fixes::{ALTERNATIVE_PREFIX, safe_fix};
pub use index::LibraryIndex;
pub use lifecycle::{LintRun, Reconciled, RootCauseGroup, group_root_causes, reconcile};
pub use markup::{BuiltinReader, Markup, MarkupError, MarkupReader};
pub use policy::{RulePolicy, rule};
pub use rules::prototype::{INTERACTIVE_KINDS, component_kind, is_interactive};
pub use shadcn::{RunnerConfig, ShadcnLint, ShadcnReport};

use delight_protocol::{
    ActorId, Artboard, ArtboardId, ComponentId, Issue, Library, Node, NodeId, Policy, ProjectId,
};

/// Who is being judged. Definition authors may style a component's own
/// elements; page authors use components as designed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthorRole {
    /// Building pages from the library.
    Page,
    /// Editing a component definition or its specimen artboard.
    Definition,
}

/// What a lint run looks at: one artboard, the author role and who made
/// the change.
#[derive(Clone, Copy, Debug)]
pub struct Target<'a> {
    pub artboard: &'a Artboard,
    pub role: AuthorRole,
    pub change_author: Option<&'a ActorId>,
}

impl<'a> Target<'a> {
    /// The actor whose change is being checked.
    pub fn by(mut self, actor: &'a ActorId) -> Self {
        self.change_author = Some(actor);
        self
    }

    /// Judges the change as `role` instead of the role inferred from the
    /// artboard.
    pub fn as_role(mut self, role: AuthorRole) -> Self {
        self.role = role;
        self
    }
}

/// What the prototype rules need to know beyond the library: which screens
/// and layers exist anywhere in the project. Without it, lint can't tell a
/// link that points at another artboard's layer from a broken one, so it
/// reports neither.
pub trait PrototypeTargets {
    /// Whether an artboard with this ID exists.
    fn screen_exists(&self, id: &ArtboardId) -> bool;
    /// A node anywhere in the project.
    fn node(&self, id: &NodeId) -> Option<Node>;
}

/// Everything lint needs to know about the project.
pub struct LintContext<'a> {
    pub project_id: ProjectId,
    pub index: LibraryIndex<'a>,
    pub policy: RulePolicy,
    /// Recorded on every issue as `reportedBy`.
    pub reporter: ActorId,
    /// RFC 3339 time recorded on new issues.
    pub now: String,
    classes: Box<dyn ClassResolver + 'a>,
    reader: Box<dyn MarkupReader + 'a>,
    targets: Option<Box<dyn PrototypeTargets + 'a>>,
}

impl<'a> LintContext<'a> {
    /// A context with the default policy (`guided`, rule defaults), the
    /// built-in class table (knowing the library's theme tokens) and the
    /// built-in markup reader.
    pub fn new(
        project_id: ProjectId,
        library: &'a Library,
        reporter: ActorId,
        now: impl Into<String>,
    ) -> Self {
        let index = LibraryIndex::new(library);
        let classes = BuiltinClasses::with_theme(index.theme_names());
        Self {
            project_id,
            index,
            policy: RulePolicy::default(),
            reporter,
            now: now.into(),
            classes: Box::new(classes),
            reader: Box::new(BuiltinReader),
            targets: None,
        }
    }

    /// Uses the project's policy.
    pub fn with_policy(mut self, policy: Policy) -> Self {
        self.policy = RulePolicy::new(policy);
        self
    }

    /// Uses another class resolver, such as the Tailwind crate's.
    pub fn with_classes(mut self, classes: impl ClassResolver + 'a) -> Self {
        self.classes = Box::new(classes);
        self
    }

    /// Uses another markup reader, such as the TSX crate's.
    pub fn with_reader(mut self, reader: impl MarkupReader + 'a) -> Self {
        self.reader = Box::new(reader);
        self
    }

    /// Lets the prototype rules check that screens and layers named by
    /// interactions exist.
    pub fn with_targets(mut self, targets: impl PrototypeTargets + 'a) -> Self {
        self.targets = Some(Box::new(targets));
        self
    }

    /// The project lookups for prototype rules, when given.
    pub fn targets(&self) -> Option<&dyn PrototypeTargets> {
        self.targets.as_deref()
    }

    pub fn classes(&self) -> &dyn ClassResolver {
        self.classes.as_ref()
    }

    pub fn library(&self) -> &'a Library {
        self.index.library
    }

    /// The component whose specimen artboard this is, if any.
    pub fn specimen_of(
        &self,
        artboard_id: &ArtboardId,
    ) -> Option<&'a delight_protocol::ComponentDefinition> {
        self.index
            .components()
            .find(|component| component.specimen_artboard_id.as_ref() == Some(artboard_id))
    }

    /// A target for `artboard`, judged as a definition author on a
    /// component's specimen artboard and as a page author elsewhere.
    pub fn target<'t>(&self, artboard: &'t Artboard) -> Target<'t> {
        let role = if self.specimen_of(&artboard.id).is_some() {
            AuthorRole::Definition
        } else {
            AuthorRole::Page
        };
        Target {
            artboard,
            role,
            change_author: None,
        }
    }

    /// Checks markup (TSX from an `insertTsx` or `replaceTsx` op, or an
    /// artboard's generated TSX). Elements carrying `data-id` map findings
    /// and fixes to their nodes. Markup that cannot be read at all is an
    /// error, which [`MarkupError::to_protocol_error`] turns into
    /// `invalid_tsx`.
    pub fn lint_markup(&self, target: Target<'_>, source: &str) -> Result<Vec<Issue>, MarkupError> {
        let markup = self.reader.read(source)?;
        Ok(rules::markup::lint(self, target, &markup))
    }

    /// Checks node properties and prototype interactions. `nodes` are the
    /// artboard's nodes (needed for context); `changed` limits findings to
    /// the changed nodes, or every node when `None`.
    pub fn lint_nodes(
        &self,
        target: Target<'_>,
        nodes: &[Node],
        changed: Option<&[NodeId]>,
    ) -> Vec<Issue> {
        let mut issues = rules::nodes::lint(self, target, nodes, changed);
        issues.extend(rules::prototype::lint(self, target, nodes, changed));
        issues
    }

    /// Checks component definitions' own classes: every definition, or the
    /// listed ones. Definition authors are judged as definition authors.
    pub fn lint_definitions(&self, components: Option<&[ComponentId]>) -> Vec<Issue> {
        rules::definitions::lint(self, components)
    }
}
