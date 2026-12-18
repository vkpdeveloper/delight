//! Rules on markup: classes, inline styles and restyled instances.

use super::{Finding, Place, conditions_for, list, short_number};
use crate::classes::{ClassGroup, ClassInfo, RADII, split_classes};
use crate::color::Oklch;
use crate::fixes::{
    ALTERNATIVE_PREFIX, SAME_HUE_DEGREES, as_alternatives, describe_choice, match_variants,
    style_from_classes, variant_attrs,
};
use crate::index::Modes;
use crate::markup::{ClassAttr, Element, Markup};
use crate::policy::rule;
use crate::{AuthorRole, LintContext, Target};
use delight_protocol::{
    ComponentDefinition, Issue, NodeId, Op, ReplaceTsx, SuggestedFix, VariableType,
};
use std::collections::BTreeSet;

/// Utilities whose arbitrary length has an exact spacing-scale class.
const SCALE_PREFIXES: &[&str] = &[
    "p", "px", "py", "pt", "pr", "pb", "pl", "ps", "pe", "gap", "gap-x", "gap-y", "space-x",
    "space-y", "m", "mx", "my", "mt", "mr", "mb", "ml", "ms", "me", "inset", "inset-x", "inset-y",
    "top", "bottom", "left", "right", "start", "end", "w", "h", "size", "min-w", "max-w", "min-h",
    "max-h",
];

/// The most near-color alternatives offered for one raw color.
const MAX_COLOR_ALTERNATIVES: usize = 3;

/// The shortest source shown when quoting a computed `className`.
const MAX_QUOTE: usize = 60;

pub(crate) fn lint(ctx: &LintContext<'_>, target: Target<'_>, markup: &Markup) -> Vec<Issue> {
    let place = Place::of(&target);
    let modes = &target.artboard.modes;
    let mut findings = Vec::new();
    for element in markup.elements() {
        if element.name.is_empty() {
            continue;
        }
        Checker {
            ctx,
            role: target.role,
            markup,
            element,
            modes,
            node_id: element.data_id().and_then(|id| NodeId::parse(id).ok()),
        }
        .check(&mut findings);
    }
    findings
        .into_iter()
        .filter_map(|finding| ctx.issue(finding, &place))
        .collect()
}

struct Checker<'c, 'a> {
    ctx: &'c LintContext<'a>,
    role: AuthorRole,
    markup: &'c Markup,
    element: &'c Element,
    modes: &'c Modes,
    node_id: Option<NodeId>,
}

impl Checker<'_, '_> {
    /// `Line 3, column 5: ` for elements that have no node yet, so the
    /// finding can still be found.
    fn at(&self) -> String {
        if self.node_id.is_some() {
            return String::new();
        }
        let (line, column) = self.markup.line_col(self.element.span.start);
        format!("Line {line}, column {column}: ")
    }

    fn tag(&self) -> String {
        format!("<{}>", self.element.name)
    }

    fn finding(&self, rule_id: &'static str, message: String) -> Finding {
        Finding::new(rule_id, message)
            .node(self.node_id.clone())
            .conditions(conditions_for(None, self.modes))
    }

    fn check(&self, findings: &mut Vec<Finding>) {
        let definition = if self.element.is_component() {
            self.ctx.index.component_named(&self.element.name)
        } else {
            None
        };
        let component_id = definition.map(|definition| definition.id.clone());
        let at = self.at();
        let tag = self.tag();

        if self.element.attr("style").is_some() {
            findings.push(
                self.finding(
                    rule::NO_INLINE_STYLES,
                    format!(
                        "{at}{tag} has a style prop. Use classes with theme tokens, or the component's variants."
                    ),
                )
                .component(component_id.clone()),
            );
        }
        if self.element.has_spread() {
            findings.push(
                self.finding(
                    rule::REQUIRE_STATIC_CLASSES,
                    format!("{at}{tag} spreads props, so its classes cannot all be checked. Write each prop out."),
                )
                .component(component_id.clone()),
            );
        }
        let classes: Vec<ClassInfo> = match self.element.class_attr() {
            ClassAttr::None => Vec::new(),
            ClassAttr::Dynamic(source) => {
                findings.push(
                    self.finding(
                        rule::REQUIRE_STATIC_CLASSES,
                        format!(
                            "{at}{tag} computes its className ({}). Write the classes as one static string so they can be checked.",
                            quote(&source)
                        ),
                    )
                    .component(component_id.clone()),
                );
                Vec::new()
            }
            ClassAttr::Static(text) => split_classes(text)
                .into_iter()
                .map(|class| self.ctx.classes().classify(class))
                .collect(),
        };

        let unknown: Vec<String> = classes
            .iter()
            .filter(|class| {
                !class.is_known()
                    && !self
                        .ctx
                        .policy
                        .allows(rule::NO_UNKNOWN_CLASSES, &class.class)
            })
            .map(|class| class.class.clone())
            .collect();
        if !unknown.is_empty() {
            let noun = if unknown.len() == 1 {
                "a class"
            } else {
                "classes"
            };
            findings.push(
                self.finding(
                    rule::NO_UNKNOWN_CLASSES,
                    format!(
                        "{at}{tag} uses {noun} that Delight does not know: {}. Remove them or add them to the theme.",
                        list(&unknown)
                    ),
                )
                .component(component_id.clone()),
            );
        }

        let restyled = match (definition, self.role) {
            (Some(definition), AuthorRole::Page) => {
                self.check_restyle(definition, &classes, findings)
            }
            _ => BTreeSet::new(),
        };
        self.check_raw_values(&classes, &restyled, component_id, findings);
        if self.role == AuthorRole::Page && !self.element.is_component() {
            self.check_library_use(&classes, findings);
        }
    }

    /// `no-restyle` on an instance, with `no-raw-colors` and
    /// `no-arbitrary-values` for the same classes. All three share the
    /// variant fix and one root cause. Returns the classes it reported.
    fn check_restyle(
        &self,
        definition: &ComponentDefinition,
        classes: &[ClassInfo],
        findings: &mut Vec<Finding>,
    ) -> BTreeSet<String> {
        let restyle: Vec<&ClassInfo> = classes
            .iter()
            .filter(|class| class.is_known() && is_restyle(definition, class))
            .filter(|class| !self.ctx.policy.allows(rule::NO_RESTYLE, &class.class))
            .collect();
        if restyle.is_empty() {
            return BTreeSet::new();
        }
        let at = self.at();
        let name = &definition.name;
        let fixes = self.variant_fixes(definition, classes, &restyle);
        let mut sorted: Vec<&str> = restyle.iter().map(|class| class.class.as_str()).collect();
        sorted.sort_unstable();
        let root = format!("restyle:{name}:{}", sorted.join(" "));
        let first_modified = restyle.iter().copied().find(|class| !class.is_base());
        let conditions = conditions_for(first_modified, self.modes);
        let component_id = Some(definition.id.clone());
        let names: Vec<String> = restyle.iter().map(|class| class.class.clone()).collect();

        let base = |rule_id: &'static str, message: String| {
            Finding::new(rule_id, message)
                .node(self.node_id.clone())
                .component(component_id.clone())
                .conditions(conditions.clone())
                .suggestions(fixes.clone())
                .root_cause(root.clone())
        };
        findings.push(base(
            rule::NO_RESTYLE,
            format!(
                "{at}{name} is restyled with {}. Use its variants instead of classes.",
                list(&names)
            ),
        ));
        let raw: Vec<String> = restyle
            .iter()
            .filter(|class| {
                class.is_raw_color() && !self.ctx.policy.allows(rule::NO_RAW_COLORS, &class.class)
            })
            .map(|class| class.class.clone())
            .collect();
        if !raw.is_empty() {
            let uncertain = restyle
                .iter()
                .filter(|class| class.is_raw_color())
                .all(|class| class.is_plain_white_or_black());
            findings.push(
                base(
                    rule::NO_RAW_COLORS,
                    format!(
                        "{at}{name} uses the raw color {}. Use a theme token.",
                        list(&raw)
                    ),
                )
                .uncertain(uncertain),
            );
        }
        let arbitrary: Vec<String> = restyle
            .iter()
            .filter(|class| {
                is_arbitrary_value(class)
                    && !self
                        .ctx
                        .policy
                        .allows(rule::NO_ARBITRARY_VALUES, &class.class)
            })
            .map(|class| class.class.clone())
            .collect();
        if !arbitrary.is_empty() {
            findings.push(base(
                rule::NO_ARBITRARY_VALUES,
                format!(
                    "{at}{name} uses the arbitrary value {}. Use the scale or a token.",
                    list(&arbitrary)
                ),
            ));
        }
        names.into_iter().collect()
    }

    /// Fixes that move restyling classes into the definition's variants:
    /// one per fitting variant choice, as alternatives when several fit.
    /// With no fitting variant, the fix drops the restyling classes.
    fn variant_fixes(
        &self,
        definition: &ComponentDefinition,
        classes: &[ClassInfo],
        restyle: &[&ClassInfo],
    ) -> Vec<SuggestedFix> {
        let owned: Vec<ClassInfo> = restyle.iter().map(|class| (*class).clone()).collect();
        let wanted = style_from_classes(&owned, &self.ctx.index, self.modes);
        let restyled: BTreeSet<&str> = restyle.iter().map(|class| class.class.as_str()).collect();
        let kept: Vec<&str> = classes
            .iter()
            .map(|class| class.class.as_str())
            .filter(|class| !restyled.contains(class))
            .collect();
        let kept_attr = if kept.is_empty() {
            String::new()
        } else {
            format!("className=\"{}\"", kept.join(" "))
        };
        let choices = match_variants(
            definition,
            &wanted,
            self.ctx.classes(),
            &self.ctx.index,
            self.modes,
        );
        let name = &definition.name;
        if choices.is_empty() {
            let tsx = self
                .markup
                .rewrite_open_tag(self.element, &["className"], &kept_attr);
            return vec![self.fix(
                format!("Remove the restyling classes and use {name} as designed"),
                tsx,
            )];
        }
        let fixes = choices
            .iter()
            .map(|choice| {
                let mut remove: Vec<&str> = vec!["className"];
                remove.extend(choice.keys().map(String::as_str));
                let mut insert = variant_attrs(definition, choice);
                if !kept_attr.is_empty() {
                    insert.push(' ');
                    insert.push_str(&kept_attr);
                }
                let tsx = self.markup.rewrite_open_tag(self.element, &remove, &insert);
                self.fix(
                    format!("Use {name} with {}", describe_choice(definition, choice)),
                    tsx,
                )
            })
            .collect();
        as_alternatives(fixes)
    }

    /// A fix that replaces this element's markup. Without a node to
    /// replace, the markup goes in the description.
    fn fix(&self, description: String, tsx: String) -> SuggestedFix {
        match &self.node_id {
            Some(node_id) => SuggestedFix {
                description,
                ops: vec![Op::ReplaceTsx(ReplaceTsx {
                    node_id: node_id.clone(),
                    tsx,
                })],
            },
            None => SuggestedFix {
                description: format!("{description}: {tsx}"),
                ops: Vec::new(),
            },
        }
    }

    /// The element's markup with one class swapped for another.
    fn swap_class(&self, classes: &[ClassInfo], from: &ClassInfo, to: &str) -> String {
        let text = classes
            .iter()
            .map(|class| {
                if std::ptr::eq(class, from) {
                    to
                } else {
                    class.class.as_str()
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        self.markup.rewrite_open_tag(
            self.element,
            &["className"],
            &format!("className=\"{text}\""),
        )
    }

    /// `no-raw-colors` and `no-arbitrary-values` on raw elements and in
    /// definitions, one finding per class so each gets its own fix.
    fn check_raw_values(
        &self,
        classes: &[ClassInfo],
        skip: &BTreeSet<String>,
        component_id: Option<delight_protocol::ComponentId>,
        findings: &mut Vec<Finding>,
    ) {
        let at = self.at();
        let tag = self.tag();
        let definition_author = self.role == AuthorRole::Definition;
        for class in classes.iter().filter(|class| !skip.contains(&class.class)) {
            if let Some(color) = class.raw_color() {
                if self.ctx.policy.allows(rule::NO_RAW_COLORS, &class.class) {
                    continue;
                }
                let plain = class.is_plain_white_or_black();
                if plain && definition_author {
                    continue;
                }
                let fixes = self
                    .color_fixes(class, color)
                    .into_iter()
                    .map(|(description, replacement)| {
                        let tsx = self.swap_class(classes, class, &replacement);
                        self.fix(description, tsx)
                    })
                    .collect();
                findings.push(
                    Finding::new(
                        rule::NO_RAW_COLORS,
                        format!(
                            "{at}{tag} uses the raw color {}. Use a theme token.",
                            class.class
                        ),
                    )
                    .uncertain(plain)
                    .node(self.node_id.clone())
                    .component(component_id.clone())
                    .conditions(conditions_for(Some(class), self.modes))
                    .suggestions(fixes)
                    .root_cause(format!("raw-color:{}", class.utility)),
                );
            } else if is_arbitrary_value(class) {
                if self
                    .ctx
                    .policy
                    .allows(rule::NO_ARBITRARY_VALUES, &class.class)
                {
                    continue;
                }
                let suggestions = scale_equivalent(class)
                    .map(|replacement| {
                        let tsx = self.swap_class(classes, class, &replacement);
                        vec![self.fix(
                            format!("Use {replacement}, the same size on the scale"),
                            tsx,
                        )]
                    })
                    .unwrap_or_default();
                findings.push(
                    Finding::new(
                        rule::NO_ARBITRARY_VALUES,
                        format!(
                            "{at}{tag} uses the arbitrary value {}. Use the scale or a token.",
                            class.class
                        ),
                    )
                    .uncertain(definition_author)
                    .node(self.node_id.clone())
                    .component(component_id.clone())
                    .conditions(conditions_for(Some(class), self.modes))
                    .suggestions(suggestions)
                    .root_cause(format!("arbitrary:{}", class.utility)),
                );
            }
        }
    }

    /// Token classes that can replace a raw color: every token with the
    /// same color, or else the nearest tokens of the same color family as
    /// alternatives. Never one guess between tokens that fit equally.
    fn color_fixes(&self, class: &ClassInfo, color: Oklch) -> Vec<(String, String)> {
        let prefix = class.prefix();
        let replacement = |token: &str| rebuild(class, &format!("{prefix}-{token}"));
        let exact = self.ctx.index.colors_equal_to(&color, self.modes);
        if !exact.is_empty() {
            let mut tokens: Vec<String> = exact
                .iter()
                .map(|variable| replacement(token_name(&variable.css_name)))
                .collect();
            tokens.dedup();
            let label = if tokens.len() > 1 {
                ALTERNATIVE_PREFIX
            } else {
                ""
            };
            return tokens
                .into_iter()
                .map(|to| (format!("{label}Use {to}, the token with this color"), to))
                .collect();
        }
        let mut near: Vec<(f64, String)> = self
            .ctx
            .index
            .bindable(&[VariableType::Color])
            .into_iter()
            .filter_map(|variable| {
                let value = self.ctx.index.resolve_color(&variable.id, self.modes)?;
                color.same_family(&value, SAME_HUE_DEGREES).then(|| {
                    (
                        color.distance(&value),
                        token_name(&variable.css_name).to_owned(),
                    )
                })
            })
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        near.dedup_by(|a, b| a.1 == b.1);
        near.into_iter()
            .take(MAX_COLOR_ALTERNATIVES)
            .map(|(_, token)| {
                let to = replacement(&token);
                (
                    format!("{ALTERNATIVE_PREFIX}Use {to}, the closest token in this color family"),
                    to,
                )
            })
            .collect()
    }

    /// `prefer-library-component` and `duplicate-control` on raw elements.
    fn check_library_use(&self, classes: &[ClassInfo], findings: &mut Vec<Finding>) {
        let at = self.at();
        let tag = self.tag();
        if let Some(component) = self
            .ctx
            .index
            .components()
            .find(|component| component.name.eq_ignore_ascii_case(&self.element.name))
        {
            let name = &component.name;
            findings.push(
                self.finding(
                    rule::DUPLICATE_CONTROL,
                    format!("{at}{tag} builds its own control, and the library has {name}. Use {name} instead."),
                )
                .component(Some(component.id.clone()))
                .root_cause(format!("duplicate:{name}")),
            );
            return;
        }
        let own: BTreeSet<&str> = classes.iter().map(|class| class.class.as_str()).collect();
        let best = self
            .ctx
            .index
            .components()
            .filter_map(|component| {
                let theirs = component_classes(component);
                let shared = own.iter().filter(|class| theirs.contains(**class)).count();
                let union = own.len() + theirs.len() - shared;
                let similarity = if union == 0 {
                    0.0
                } else {
                    shared as f64 / union as f64
                };
                (shared >= 3 && similarity >= 0.6).then_some((similarity, component))
            })
            .max_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((_, component)) = best {
            let name = &component.name;
            findings.push(
                self.finding(
                    rule::PREFER_LIBRARY_COMPONENT,
                    format!("{at}{tag} repeats the classes of {name}. Use {name} instead."),
                )
                .uncertain(true)
                .component(Some(component.id.clone()))
                .root_cause(format!("prefer:{name}")),
            );
        }
    }
}

/// Whether a class changes an instance's look in a way its definition does
/// not allow. Layout and behavior utilities are always allowed.
fn is_restyle(definition: &ComponentDefinition, class: &ClassInfo) -> bool {
    if class.group != ClassGroup::Style {
        return false;
    }
    if class.props.is_empty() || class.state().is_some() {
        return true;
    }
    !class.props.iter().all(|prop| {
        let key = match class.breakpoint() {
            Some(breakpoint) => format!("{breakpoint}:{prop}"),
            None => (*prop).to_owned(),
        };
        definition
            .override_rules
            .allowed
            .iter()
            .any(|allowed| allowed.as_str() == key)
    })
}

/// An arbitrary value that is not a color (colors are `no-raw-colors`).
fn is_arbitrary_value(class: &ClassInfo) -> bool {
    class.is_arbitrary() && class.raw_color().is_none()
}

/// The scale class with exactly the same size, such as `p-4.5` for
/// `p-[18px]` or `rounded-lg` for `rounded-[8px]`.
fn scale_equivalent(class: &ClassInfo) -> Option<String> {
    let px = class.px()?;
    let prefix = class.prefix();
    if SCALE_PREFIXES.contains(&prefix) {
        if px < 0.0 || px.fract() != 0.0 {
            return None;
        }
        let negative = class
            .class
            .rsplit(':')
            .next()
            .is_some_and(|last| last.starts_with('-'));
        let sign = if negative { "-" } else { "" };
        return Some(rebuild(
            class,
            &format!("{sign}{prefix}-{}", short_number(px / 4.0)),
        ));
    }
    if prefix.starts_with("rounded") {
        let (name, _) = RADII
            .iter()
            .find(|(_, size)| (*size - px).abs() < f64::EPSILON)?;
        return Some(rebuild(class, &format!("{prefix}-{name}")));
    }
    None
}

/// A class with the original's modifiers and a new utility.
fn rebuild(class: &ClassInfo, utility: &str) -> String {
    if class.modifiers.is_empty() {
        utility.to_owned()
    } else {
        format!("{}:{utility}", class.modifiers.join(":"))
    }
}

/// The class value for a variable's CSS name: `--color-primary` and
/// `--primary` are both `primary`.
pub(crate) fn token_name(css_name: &str) -> &str {
    let name = css_name.trim_start_matches("--");
    name.strip_prefix("color-").unwrap_or(name)
}

/// Every class a definition puts on its root by default.
fn component_classes(component: &ComponentDefinition) -> BTreeSet<&str> {
    let mut classes: BTreeSet<&str> = split_classes(&component.base_classes).into_iter().collect();
    for axis in &component.variants {
        if let Some(option) = axis
            .options
            .iter()
            .find(|option| option.name == axis.default_option)
        {
            classes.extend(split_classes(&option.classes));
        }
    }
    classes
}

fn quote(source: &str) -> String {
    let source = source.trim();
    if source.chars().count() <= MAX_QUOTE {
        return source.to_owned();
    }
    let cut: String = source.chars().take(MAX_QUOTE).collect();
    format!("{cut}…")
}
