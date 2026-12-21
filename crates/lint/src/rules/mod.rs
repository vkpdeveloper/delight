//! The Delight rules, and the one place findings become issues.

pub mod definitions;
pub mod markup;
pub mod nodes;
pub mod prototype;

use crate::classes::ClassInfo;
use crate::{LintContext, Target};
use delight_protocol::{
    ArtboardId, BREAKPOINTS, ComponentId, Issue, IssueId, IssueSource, IssueStatus, NodeId,
    PreviewConditions, SuggestedFix,
};

/// A finding before policy and bookkeeping are applied.
#[derive(Clone, Debug)]
pub(crate) struct Finding {
    pub rule: &'static str,
    /// Uncertain findings are never more than suggestions.
    pub uncertain: bool,
    pub message: String,
    pub node_id: Option<NodeId>,
    pub component_id: Option<ComponentId>,
    pub conditions: Option<PreviewConditions>,
    pub suggestions: Vec<SuggestedFix>,
    pub root_cause: Option<String>,
}

impl Finding {
    pub fn new(rule: &'static str, message: impl Into<String>) -> Self {
        Self {
            rule,
            uncertain: false,
            message: message.into(),
            node_id: None,
            component_id: None,
            conditions: None,
            suggestions: Vec::new(),
            root_cause: None,
        }
    }

    pub fn uncertain(mut self, uncertain: bool) -> Self {
        self.uncertain = uncertain;
        self
    }

    pub fn node(mut self, node_id: Option<NodeId>) -> Self {
        self.node_id = node_id;
        self
    }

    pub fn component(mut self, component_id: Option<ComponentId>) -> Self {
        self.component_id = component_id;
        self
    }

    pub fn conditions(mut self, conditions: Option<PreviewConditions>) -> Self {
        self.conditions = conditions;
        self
    }

    pub fn suggestions(mut self, suggestions: Vec<SuggestedFix>) -> Self {
        self.suggestions = suggestions;
        self
    }

    pub fn root_cause(mut self, root_cause: impl Into<String>) -> Self {
        self.root_cause = Some(root_cause.into());
        self
    }
}

/// Where a finding sits when it is not on an artboard target (definitions).
pub(crate) struct Place<'a> {
    pub page_id: Option<delight_protocol::PageId>,
    pub artboard_id: Option<ArtboardId>,
    pub revision: delight_protocol::Revision,
    pub change_author: Option<&'a delight_protocol::ActorId>,
}

impl Place<'_> {
    pub fn of<'t>(target: &Target<'t>) -> Place<'t> {
        Place {
            page_id: Some(target.artboard.page_id.clone()),
            artboard_id: Some(target.artboard.id.clone()),
            revision: target.artboard.revision,
            change_author: target.change_author,
        }
    }
}

impl LintContext<'_> {
    /// Applies the policy and fills in the issue's bookkeeping. `None` when
    /// the rule is off.
    pub(crate) fn issue(&self, finding: Finding, place: &Place<'_>) -> Option<Issue> {
        let severity = self.policy.severity(finding.rule, finding.uncertain)?;
        Some(Issue {
            id: IssueId::generate(),
            project_id: self.project_id.clone(),
            source: IssueSource::Delight,
            rule: finding.rule.to_owned(),
            severity,
            status: IssueStatus::Open,
            message: finding.message,
            page_id: place.page_id.clone(),
            artboard_id: place.artboard_id.clone(),
            node_id: finding.node_id,
            component_id: finding.component_id,
            revision: place.revision,
            change_author: place.change_author.cloned(),
            reported_by: self.reporter.clone(),
            conditions: finding.conditions,
            suggestions: finding.suggestions,
            root_cause: finding.root_cause,
            created_at: self.now.clone(),
        })
    }
}

/// The preview conditions under which a class applies: its breakpoint's
/// width, its state and the artboard's modes. `None` when there is nothing
/// to set.
pub(crate) fn conditions_for(
    class: Option<&ClassInfo>,
    modes: &crate::index::Modes,
) -> Option<PreviewConditions> {
    let width = class.and_then(ClassInfo::breakpoint).and_then(|name| {
        BREAKPOINTS
            .iter()
            .find(|(breakpoint, _)| *breakpoint == name)
            .map(|(_, width)| *width)
    });
    let state = class.and_then(ClassInfo::state).map(str::to_owned);
    if width.is_none() && state.is_none() && modes.is_empty() {
        return None;
    }
    Some(PreviewConditions {
        width,
        modes: modes.clone(),
        state,
    })
}

/// `a, b and c`.
pub(crate) fn list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// A number as a short decimal: `4.5`, `18`.
pub(crate) fn short_number(value: f64) -> String {
    let rounded = (value * 1000.0).round() / 1000.0;
    if rounded.fract() == 0.0 {
        format!("{rounded:.0}")
    } else {
        let text = format!("{rounded:.3}");
        text.trim_end_matches('0').trim_end_matches('.').to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_lists_and_numbers() {
        assert_eq!(list(&[]), "");
        assert_eq!(list(&[String::from("a")]), "a");
        assert_eq!(
            list(&[String::from("a"), String::from("b"), String::from("c")]),
            "a, b and c"
        );
        assert_eq!(short_number(4.5), "4.5");
        assert_eq!(short_number(18.0), "18");
        assert_eq!(short_number(3.25), "3.25");
    }
}
