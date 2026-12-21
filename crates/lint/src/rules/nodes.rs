//! Rules on node properties: instance overrides, raw colors, values that
//! copy a token and spacing off the scale.

use super::markup::token_name;
use super::{Finding, Place, conditions_for, list, short_number};
use crate::color::{Oklch, parse_color};
use crate::fixes::{
    ALTERNATIVE_PREFIX, SAME_HUE_DEGREES, as_alternatives, describe_choice, match_variants,
    style_from_props,
};
use crate::index::{Modes, number_px};
use crate::policy::rule;
use crate::{AuthorRole, LintContext, Target};
use delight_protocol::{
    ComponentDefinition, Issue, Node, NodeId, NodeKind, NumberValue, Op, PatchNode, PropKey,
    PropValue, SetInstance, SuggestedFix, TokenRef, Unit, Variable, VariableType,
};
use std::collections::{BTreeMap, BTreeSet};

/// Keys that place an instance in its parent or carry its content. They
/// never count as restyling.
const NEUTRAL_KEYS: &[&str] = &[
    "x",
    "y",
    "widthMode",
    "heightMode",
    "position",
    "rotation",
    "content",
    "ariaLabel",
    "alt",
    "tag",
    "assetId",
];

/// Keys checked against the spacing scale.
const SPACING_KEYS: &[&str] = &[
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "gap",
    "rowGap",
    "columnGap",
];

const COLOR_KEYS: &[&str] = &["fill", "stroke", "color"];

/// The most near-color alternatives offered for one raw color.
const MAX_COLOR_ALTERNATIVES: usize = 3;

pub(crate) fn lint(
    ctx: &LintContext<'_>,
    target: Target<'_>,
    nodes: &[Node],
    changed: Option<&[NodeId]>,
) -> Vec<Issue> {
    let place = Place::of(&target);
    let changed: Option<BTreeSet<&NodeId>> = changed.map(|ids| ids.iter().collect());
    let mut findings = Vec::new();
    for node in nodes {
        if node.artboard_id != target.artboard.id
            || changed.as_ref().is_some_and(|ids| !ids.contains(&&node.id))
        {
            continue;
        }
        NodeChecker {
            ctx,
            role: target.role,
            node,
            modes: &target.artboard.modes,
        }
        .check(&mut findings);
    }
    findings
        .into_iter()
        .filter_map(|finding| ctx.issue(finding, &place))
        .collect()
}

struct NodeChecker<'c, 'a> {
    ctx: &'c LintContext<'a>,
    role: AuthorRole,
    node: &'c Node,
    modes: &'c Modes,
}

impl NodeChecker<'_, '_> {
    fn finding(&self, rule_id: &'static str, message: String) -> Finding {
        Finding::new(rule_id, message)
            .node(Some(self.node.id.clone()))
            .conditions(conditions_for(None, self.modes))
    }

    fn name(&self) -> String {
        format!("\"{}\"", self.node.name)
    }

    fn check(&self, findings: &mut Vec<Finding>) {
        let definition = self
            .node
            .instance
            .as_ref()
            .and_then(|instance| self.ctx.index.component(&instance.component_id));
        let restyled = match (definition, self.role) {
            (Some(definition), AuthorRole::Page) => self.check_restyle(definition, findings),
            _ => BTreeSet::new(),
        };
        let component_id = definition.map(|definition| definition.id.clone());
        for (key, value) in &self.node.props {
            if restyled.contains(key) {
                continue;
            }
            match value {
                PropValue::Color(color) => {
                    if let Some(parsed) = parse_color(&color.value) {
                        self.check_color(key, &color.value, parsed, &component_id, None, findings);
                    }
                }
                PropValue::Number(number) => {
                    self.check_number(key, number, &component_id, findings)
                }
                _ => {}
            }
        }
        if self.role == AuthorRole::Page
            && self.node.instance.is_none()
            && matches!(self.node.kind, NodeKind::Frame | NodeKind::Group)
        {
            self.check_duplicate(findings);
        }
    }

    /// `no-restyle` on an instance's overrides, with `no-raw-colors` for
    /// raw colors among them. Returns the keys it reported.
    fn check_restyle(
        &self,
        definition: &ComponentDefinition,
        findings: &mut Vec<Finding>,
    ) -> BTreeSet<PropKey> {
        let overrides: BTreeMap<PropKey, PropValue> = self
            .node
            .props
            .iter()
            .filter(|(key, _)| {
                !NEUTRAL_KEYS.contains(&key.base())
                    && !definition.override_rules.allowed.contains(key)
                    && !self.ctx.policy.allows(rule::NO_RESTYLE, key.as_str())
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        if overrides.is_empty() {
            return BTreeSet::new();
        }
        let keys: Vec<PropKey> = overrides.keys().cloned().collect();
        let fixes = self.variant_fixes(definition, &overrides, &keys);
        let name = &definition.name;
        let key_names: Vec<String> = keys.iter().map(|key| key.as_str().to_owned()).collect();
        let root = format!("restyle:{name}:{}", key_names.join(" "));
        let component_id = Some(definition.id.clone());
        findings.push(
            self.finding(
                rule::NO_RESTYLE,
                format!(
                    "{} overrides {} on {name}. Use its variants instead.",
                    self.name(),
                    list(&key_names)
                ),
            )
            .component(component_id.clone())
            .suggestions(fixes.clone())
            .root_cause(root.clone()),
        );
        for (key, value) in &overrides {
            if let PropValue::Color(color) = value
                && let Some(parsed) = parse_color(&color.value)
            {
                self.check_color(
                    key,
                    &color.value,
                    parsed,
                    &component_id,
                    Some((fixes.as_slice(), root.as_str())),
                    findings,
                );
            }
        }
        overrides.into_keys().collect()
    }

    fn variant_fixes(
        &self,
        definition: &ComponentDefinition,
        overrides: &BTreeMap<PropKey, PropValue>,
        keys: &[PropKey],
    ) -> Vec<SuggestedFix> {
        let wanted = style_from_props(overrides, &self.ctx.index, self.modes);
        let choices = match_variants(
            definition,
            &wanted,
            self.ctx.classes(),
            &self.ctx.index,
            self.modes,
        );
        let name = &definition.name;
        let set = |variants: BTreeMap<String, String>| {
            vec![Op::SetInstance(SetInstance {
                node_id: self.node.id.clone(),
                component_id: None,
                variants,
                props: BTreeMap::new(),
                reset: keys.to_vec(),
                reset_all: false,
            })]
        };
        if choices.is_empty() {
            return vec![SuggestedFix {
                description: format!("Remove the overrides and use {name} as designed"),
                ops: set(BTreeMap::new()),
            }];
        }
        as_alternatives(
            choices
                .into_iter()
                .map(|choice| SuggestedFix {
                    description: format!(
                        "Use {name} with {}",
                        describe_choice(definition, &choice)
                    ),
                    ops: set(choice),
                })
                .collect(),
        )
    }

    /// `no-raw-colors` on a literal color. Inside a restyle, the finding
    /// shares the restyle's fixes and root cause.
    fn check_color(
        &self,
        key: &PropKey,
        literal: &str,
        color: Oklch,
        component_id: &Option<delight_protocol::ComponentId>,
        restyle: Option<(&[SuggestedFix], &str)>,
        findings: &mut Vec<Finding>,
    ) {
        if !COLOR_KEYS.contains(&key.base()) || self.ctx.policy.allows(rule::NO_RAW_COLORS, literal)
        {
            return;
        }
        let plain = is_white_or_black(&color);
        if plain && self.role == AuthorRole::Definition {
            return;
        }
        let (suggestions, root) = match restyle {
            Some((fixes, root)) => (fixes.to_vec(), root.to_owned()),
            None => (
                self.color_fixes(key, &color),
                format!("raw-color:{}", literal.trim().to_ascii_lowercase()),
            ),
        };
        findings.push(
            self.finding(
                rule::NO_RAW_COLORS,
                format!(
                    "{} uses the raw color {literal} for {}. Bind a color token.",
                    self.name(),
                    key.as_str()
                ),
            )
            .uncertain(plain)
            .component(component_id.clone())
            .suggestions(suggestions)
            .root_cause(root),
        );
    }

    /// Binds the property to every token with this color, or offers the
    /// nearest tokens of the same family as alternatives.
    fn color_fixes(&self, key: &PropKey, color: &Oklch) -> Vec<SuggestedFix> {
        let exact = self.ctx.index.colors_equal_to(color, self.modes);
        if !exact.is_empty() {
            return as_alternatives(
                exact
                    .into_iter()
                    .map(|variable| self.bind(key, variable, "the token with this color"))
                    .collect(),
            );
        }
        let mut near: Vec<(f64, &Variable)> = self
            .ctx
            .index
            .bindable(&[VariableType::Color])
            .into_iter()
            .filter_map(|variable| {
                let value = self.ctx.index.resolve_color(&variable.id, self.modes)?;
                color
                    .same_family(&value, SAME_HUE_DEGREES)
                    .then(|| (color.distance(&value), variable))
            })
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        near.into_iter()
            .take(MAX_COLOR_ALTERNATIVES)
            .map(|(_, variable)| {
                let mut fix = self.bind(key, variable, "the closest token in this color family");
                fix.description = format!("{ALTERNATIVE_PREFIX}{}", fix.description);
                fix
            })
            .collect()
    }

    fn bind(&self, key: &PropKey, variable: &Variable, why: &str) -> SuggestedFix {
        self.set(
            key,
            PropValue::Token(TokenRef {
                variable_id: variable.id.clone(),
            }),
            format!(
                "Bind {} to {}, {why}",
                key.as_str(),
                token_name(&variable.css_name)
            ),
        )
    }

    fn set(&self, key: &PropKey, value: PropValue, description: String) -> SuggestedFix {
        SuggestedFix {
            description,
            ops: vec![Op::PatchNode(PatchNode {
                node_id: self.node.id.clone(),
                name: None,
                visible: None,
                locked: None,
                set: BTreeMap::from([(key.clone(), value)]),
                unset: Vec::new(),
                interactions: None,
            })],
        }
    }

    /// `detached-value` for a literal that equals a token, and
    /// `no-arbitrary-values` for spacing off the scale.
    fn check_number(
        &self,
        key: &PropKey,
        number: &NumberValue,
        component_id: &Option<delight_protocol::ComponentId>,
        findings: &mut Vec<Finding>,
    ) {
        let Some(spec) = key.spec() else { return };
        let Some(px) = number_px(number) else { return };
        let shown = format!("{}{}", short_number(number.value), unit_suffix(number.unit));
        if !spec.tokens.is_empty() && !self.ctx.policy.allows(rule::DETACHED_VALUE, key.as_str()) {
            let matches: Vec<&Variable> = self
                .ctx
                .index
                .bindable(spec.tokens)
                .into_iter()
                .filter(|variable| {
                    self.ctx
                        .index
                        .resolve_number(&variable.id, self.modes)
                        .is_some_and(|value| (value - px).abs() < 0.001)
                })
                .collect();
            if !matches.is_empty() {
                let names: Vec<String> = matches
                    .iter()
                    .map(|variable| token_name(&variable.css_name).to_owned())
                    .collect();
                let fixes = as_alternatives(
                    matches
                        .into_iter()
                        .map(|variable| self.bind(key, variable, "the token with this value"))
                        .collect(),
                );
                findings.push(
                    self.finding(
                        rule::DETACHED_VALUE,
                        format!(
                            "{} sets {} to {shown}, the value of {}. Bind the token so the value follows it.",
                            self.name(),
                            key.as_str(),
                            list(&names)
                        ),
                    )
                    .component(component_id.clone())
                    .suggestions(fixes),
                );
                return;
            }
        }
        if SPACING_KEYS.contains(&key.base())
            && !on_spacing_scale(px)
            && !self
                .ctx
                .policy
                .allows(rule::NO_ARBITRARY_VALUES, key.as_str())
        {
            let fixes = nearest_on_scale(px)
                .into_iter()
                .map(|value| {
                    self.set(
                        key,
                        PropValue::Number(NumberValue {
                            value,
                            unit: Unit::Px,
                        }),
                        format!(
                            "{ALTERNATIVE_PREFIX}Use {}px for {}",
                            short_number(value),
                            key.as_str()
                        ),
                    )
                })
                .collect();
            findings.push(
                self.finding(
                    rule::NO_ARBITRARY_VALUES,
                    format!(
                        "{} sets {} to {shown}, which is off the spacing scale.",
                        self.name(),
                        key.as_str()
                    ),
                )
                .uncertain(self.role == AuthorRole::Definition)
                .component(component_id.clone())
                .suggestions(fixes)
                .root_cause(format!("off-scale:{}", key.as_str())),
            );
        }
    }

    /// `duplicate-control`: a frame named like a library component.
    fn check_duplicate(&self, findings: &mut Vec<Finding>) {
        let name = self.node.name.trim();
        if let Some(component) = self
            .ctx
            .index
            .components()
            .find(|component| component.name.eq_ignore_ascii_case(name))
        {
            let component_name = &component.name;
            findings.push(
                self.finding(
                    rule::DUPLICATE_CONTROL,
                    format!(
                        "{} rebuilds a control the library has. Use the {component_name} component instead.",
                        self.name()
                    ),
                )
                .component(Some(component.id.clone()))
                .root_cause(format!("duplicate:{component_name}")),
            );
        }
    }
}

fn is_white_or_black(color: &Oklch) -> bool {
    color.c < 0.01 && (color.l > 0.99 || color.l < 0.01)
}

fn unit_suffix(unit: Unit) -> &'static str {
    match unit {
        Unit::None => "",
        Unit::Px => "px",
        Unit::Rem => "rem",
        Unit::Em => "em",
        Unit::Percent => "%",
        Unit::Deg => "deg",
        Unit::Ms => "ms",
    }
}

/// The step between spacing values at `px`: 2 px up to 16, then 4.
fn step_at(px: f64) -> f64 {
    if px <= 16.0 { 2.0 } else { 4.0 }
}

/// Whether a spacing value sits on Delight's spacing scale (0, 1, then
/// steps of 2 up to 16 and of 4 above).
pub(crate) fn on_spacing_scale(px: f64) -> bool {
    if px < 0.0 || px.fract() != 0.0 {
        return false;
    }
    px <= 1.0 || (px % step_at(px)) == 0.0
}

/// The values on the scale just below and above `px`.
fn nearest_on_scale(px: f64) -> Vec<f64> {
    let below = {
        let step = step_at(px);
        (px / step).floor() * step
    };
    let mut above = below + step_at(below + 0.5);
    if above <= px {
        above += step_at(above);
    }
    let mut values = vec![below.max(0.0), above];
    values.dedup();
    values
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_spacing_scale() {
        for px in [0.0, 1.0, 2.0, 8.0, 14.0, 16.0, 20.0, 24.0, 48.0] {
            assert!(on_spacing_scale(px), "{px} should be on the scale");
        }
        for px in [3.0, 15.0, 18.0, 22.0, 2.5, -4.0] {
            assert!(!on_spacing_scale(px), "{px} should be off the scale");
        }
        assert_eq!(nearest_on_scale(18.0), [16.0, 20.0]);
        assert_eq!(nearest_on_scale(15.0), [14.0, 16.0]);
        assert_eq!(nearest_on_scale(3.0), [2.0, 4.0]);
    }
}
