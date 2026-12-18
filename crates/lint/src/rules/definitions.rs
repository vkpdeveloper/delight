//! Rules on component definitions' own classes. Definition authors may
//! style their component freely, so only unknown classes, raw colors and
//! arbitrary values are checked, and arbitrary values are suggestions.

use super::{Finding, Place, list};
use crate::LintContext;
use crate::classes::split_classes;
use crate::policy::rule;
use delight_protocol::{ComponentDefinition, ComponentId, Issue};

pub(crate) fn lint(ctx: &LintContext<'_>, components: Option<&[ComponentId]>) -> Vec<Issue> {
    let mut issues = Vec::new();
    for definition in ctx.index.components() {
        if components.is_some_and(|ids| !ids.contains(&definition.id)) {
            continue;
        }
        let place = Place {
            page_id: None,
            artboard_id: definition.specimen_artboard_id.clone(),
            revision: definition.revision,
            change_author: None,
        };
        issues.extend(
            check(ctx, definition)
                .into_iter()
                .filter_map(|finding| ctx.issue(finding, &place)),
        );
    }
    issues
}

fn check(ctx: &LintContext<'_>, definition: &ComponentDefinition) -> Vec<Finding> {
    let mut sources: Vec<(String, &str)> = vec![(
        String::from("base classes"),
        definition.base_classes.as_str(),
    )];
    for axis in &definition.variants {
        for option in &axis.options {
            sources.push((
                format!("{} {}", axis.name, option.name),
                option.classes.as_str(),
            ));
        }
    }
    let mut unknown = Vec::new();
    let mut raw = Vec::new();
    let mut arbitrary = Vec::new();
    for (place, classes) in &sources {
        for class in split_classes(classes) {
            let info = ctx.classes().classify(class);
            let entry = format!("{class} ({place})");
            if !info.is_known() {
                if !ctx.policy.allows(rule::NO_UNKNOWN_CLASSES, class) {
                    unknown.push(entry);
                }
            } else if info.is_raw_color() {
                if !info.is_plain_white_or_black() && !ctx.policy.allows(rule::NO_RAW_COLORS, class)
                {
                    raw.push(entry);
                }
            } else if info.is_arbitrary() && !ctx.policy.allows(rule::NO_ARBITRARY_VALUES, class) {
                arbitrary.push(entry);
            }
        }
    }
    let name = &definition.name;
    let id = &definition.id;
    let finding = |rule_id: &'static str, message: String| {
        Finding::new(rule_id, message)
            .component(Some(id.clone()))
            .root_cause(format!("definition:{id}:{rule_id}"))
    };
    let mut findings = Vec::new();
    if !unknown.is_empty() {
        findings.push(finding(
            rule::NO_UNKNOWN_CLASSES,
            format!(
                "The {name} definition uses classes Delight does not know: {}.",
                list(&unknown)
            ),
        ));
    }
    if !raw.is_empty() {
        findings.push(finding(
            rule::NO_RAW_COLORS,
            format!(
                "The {name} definition uses raw colors: {}. Use theme tokens so modes and themes apply.",
                list(&raw)
            ),
        ));
    }
    if !arbitrary.is_empty() {
        findings.push(
            finding(
                rule::NO_ARBITRARY_VALUES,
                format!(
                    "The {name} definition uses arbitrary values: {}. Check that the scale has no fit.",
                    list(&arbitrary)
                ),
            )
            .uncertain(true),
        );
    }
    findings
}
