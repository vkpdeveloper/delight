//! Delight's rules on markup, node properties and definitions, the fixes
//! they offer, and the issue lifecycle.

mod common;

use common::{ARTBOARD, BUTTON, NOW, SPECIMEN, artboard, context, library, library_with, node};
use delight_lint::lifecycle::{invalidated_exceptions, mark_stale};
use delight_lint::status::{shadcn_check, strict_gate};
use delight_lint::{
    ALTERNATIVE_PREFIX, AuthorRole, LintRun, group_root_causes, reconcile, rule, safe_fix,
};
use delight_protocol::{
    ActorId, ArtboardId, CheckFailed, CheckNotRun, CheckStatus, ComponentDefinition, ComponentId,
    Enforcement, ErrorCode, ExceptionId, ExceptionScope, Issue, IssueSource, IssueStatus, NodeId,
    Op, Policy, PolicyException, PropKey, PropValue, RuleConfig, RuleLevel, Severity, SuggestedFix,
};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

const SAVE: &str =
    "<Button data-id=\"n_save0001\" className=\"bg-blue-600 rounded-full p-[18px]\">Save</Button>";

fn rules(issues: &[Issue]) -> BTreeSet<&str> {
    issues.iter().map(|issue| issue.rule.as_str()).collect()
}

fn find<'a>(issues: &'a [Issue], rule_id: &str) -> &'a Issue {
    issues
        .iter()
        .find(|issue| issue.rule == rule_id)
        .unwrap_or_else(|| panic!("no {rule_id} finding in {issues:#?}"))
}

fn replaced_tsx(fix: &SuggestedFix) -> &str {
    match fix.ops.as_slice() {
        [Op::ReplaceTsx(replace)] => &replace.tsx,
        other => panic!("expected one replaceTsx op, got {other:?}"),
    }
}

fn fixes_naming<'a>(issues: &'a [Issue], class: &str) -> &'a [SuggestedFix] {
    &issues
        .iter()
        .find(|issue| issue.message.contains(class))
        .unwrap_or_else(|| panic!("no finding for {class}"))
        .suggestions
}

fn button_id() -> ComponentId {
    ComponentId::parse(BUTTON).expect("component id")
}

fn node_id(id: &str) -> NodeId {
    NodeId::parse(id).expect("node id")
}

fn artboard_id() -> ArtboardId {
    ArtboardId::parse(ARTBOARD).expect("artboard id")
}

#[test]
fn restyled_button_becomes_its_variants() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let author = ActorId::parse("act_agent0001").expect("actor id");
    let issues = ctx
        .lint_markup(ctx.target(&board).by(&author), SAVE)
        .expect("lint");

    assert_eq!(
        rules(&issues),
        BTreeSet::from([
            rule::NO_RESTYLE,
            rule::NO_RAW_COLORS,
            rule::NO_ARBITRARY_VALUES
        ]),
        "{issues:#?}"
    );
    let expected = "<Button data-id=\"n_save0001\" variant=\"primary\" size=\"lg\">Save</Button>";
    for issue in &issues {
        assert_eq!(issue.source, IssueSource::Delight);
        assert_eq!(issue.status, IssueStatus::Open);
        assert_eq!(issue.severity, Severity::Warning, "{}", issue.rule);
        assert_eq!(issue.node_id, Some(node_id("n_save0001")));
        assert_eq!(issue.component_id, Some(button_id()));
        assert_eq!(issue.artboard_id, Some(artboard_id()));
        assert_eq!(issue.revision, 5);
        assert_eq!(issue.change_author.as_ref(), Some(&author));
        assert_eq!(issue.created_at, NOW);
        assert_eq!(
            issue.root_cause.as_deref(),
            Some("restyle:Button:bg-blue-600 p-[18px] rounded-full")
        );
        assert_eq!(issue.suggestions.len(), 1, "{:#?}", issue.suggestions);
        let fix = safe_fix(&issue.suggestions).expect("one certain fix");
        assert_eq!(fix.description, "Use Button with variant primary, size lg");
        assert_eq!(replaced_tsx(fix), expected);
    }
    assert!(
        find(&issues, rule::NO_RESTYLE)
            .message
            .contains("bg-blue-600")
    );
}

#[test]
fn findings_without_a_node_carry_the_fix_in_words() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let source = "<Button className=\"bg-blue-600 rounded-full p-[18px]\">Save</Button>";
    let issues = ctx.lint_markup(ctx.target(&board), source).expect("lint");
    let restyle = find(&issues, rule::NO_RESTYLE);
    assert_eq!(restyle.node_id, None);
    assert!(
        restyle.message.starts_with("Line 1, column 1: "),
        "{}",
        restyle.message
    );
    let fix = &restyle.suggestions[0];
    assert!(fix.ops.is_empty());
    assert!(
        fix.description
            .ends_with(": <Button variant=\"primary\" size=\"lg\">Save</Button>"),
        "{}",
        fix.description
    );
}

#[test]
fn two_fitting_variants_are_alternatives() {
    let library = library_with(true, Vec::new());
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let issues = ctx.lint_markup(ctx.target(&board), SAVE).expect("lint");
    let restyle = find(&issues, rule::NO_RESTYLE);
    assert_eq!(restyle.suggestions.len(), 2, "{:#?}", restyle.suggestions);
    assert!(
        restyle
            .suggestions
            .iter()
            .all(|fix| fix.description.starts_with(ALTERNATIVE_PREFIX))
    );
    assert!(safe_fix(&restyle.suggestions).is_none());
    let tsx: Vec<&str> = restyle.suggestions.iter().map(replaced_tsx).collect();
    assert_eq!(
        tsx,
        [
            "<Button data-id=\"n_save0001\" variant=\"primary\" size=\"lg\">Save</Button>",
            "<Button data-id=\"n_save0001\" variant=\"info\" size=\"lg\">Save</Button>",
        ]
    );
}

#[test]
fn layout_classes_are_not_restyling() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let source = "<Button data-id=\"n_save0001\" variant=\"primary\" className=\"w-full mt-4 md:w-1/2 self-end\">Save</Button>";
    let issues = ctx.lint_markup(ctx.target(&board), source).expect("lint");
    assert!(issues.is_empty(), "{issues:#?}");
}

#[test]
fn raw_elements_get_token_and_scale_fixes() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let source = "<div data-id=\"n_card0001\" className=\"bg-[#2563eb] p-[18px] rounded-[8px] text-blue-700\">Hi</div>";
    let issues = ctx.lint_markup(ctx.target(&board), source).expect("lint");
    assert_eq!(issues.len(), 4, "{issues:#?}");

    let fix = safe_fix(fixes_naming(&issues, "bg-[#2563eb]")).expect("exact token");
    assert_eq!(
        replaced_tsx(fix),
        "<div data-id=\"n_card0001\" className=\"bg-primary p-[18px] rounded-[8px] text-blue-700\">Hi</div>"
    );
    let fix = safe_fix(fixes_naming(&issues, "p-[18px]")).expect("same size on the scale");
    assert!(replaced_tsx(fix).contains("className=\"bg-[#2563eb] p-4.5 rounded-[8px]"));
    let fix = safe_fix(fixes_naming(&issues, "rounded-[8px]")).expect("named radius");
    assert!(replaced_tsx(fix).contains(" rounded-lg "));

    let near = fixes_naming(&issues, "text-blue-700");
    assert_eq!(near.len(), 1, "{near:#?}");
    assert!(near[0].description.starts_with(ALTERNATIVE_PREFIX));
    assert!(replaced_tsx(&near[0]).contains(" text-primary\""));
    assert!(safe_fix(near).is_none());

    let raw = issues
        .iter()
        .filter(|issue| issue.rule == rule::NO_RAW_COLORS)
        .count();
    assert_eq!(raw, 2);
    assert!(
        issues
            .iter()
            .all(|issue| issue.node_id == Some(node_id("n_card0001")))
    );
}

#[test]
fn unreadable_classes_are_reported() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let source = "<div data-id=\"n_card0001\" style={{ color: \"red\" }} {...rest}>\n  <span data-id=\"n_text0001\" className={cn(\"p-4\", big && \"p-8\")}>Hi</span>\n  <p data-id=\"n_para0001\" className=\"p-4 sparkle-lg\">There</p>\n</div>";
    let issues = ctx.lint_markup(ctx.target(&board), source).expect("lint");
    assert_eq!(
        rules(&issues),
        BTreeSet::from([
            rule::NO_INLINE_STYLES,
            rule::REQUIRE_STATIC_CLASSES,
            rule::NO_UNKNOWN_CLASSES
        ]),
        "{issues:#?}"
    );
    let static_classes: Vec<&Issue> = issues
        .iter()
        .filter(|issue| issue.rule == rule::REQUIRE_STATIC_CLASSES)
        .collect();
    assert_eq!(static_classes.len(), 2, "spread and computed className");
    let unknown = find(&issues, rule::NO_UNKNOWN_CLASSES);
    assert_eq!(unknown.node_id, Some(node_id("n_para0001")));
    assert!(unknown.message.contains("sparkle-lg"));
    assert!(!unknown.message.contains("p-4"));
}

#[test]
fn unreadable_markup_is_invalid_tsx() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let error = ctx
        .lint_markup(ctx.target(&board), "<Button>\n  Save</Card>")
        .expect_err("mismatched tags");
    let error = error.to_protocol_error();
    assert_eq!(error.code, ErrorCode::InvalidTsx);
    assert_eq!(error.details.line, Some(2));
    assert!(error.details.column.is_some());
}

#[test]
fn definition_authors_may_style_their_component() {
    let library = library();
    let ctx = context(&library);
    let specimen = artboard(SPECIMEN, 2);
    let target = ctx.target(&specimen);
    assert_eq!(target.role, AuthorRole::Definition);
    let source = "<Button data-id=\"n_spec0001\" className=\"rounded-full text-white bg-blue-600\">Save</Button>";
    let issues = ctx.lint_markup(target, source).expect("lint");
    assert!(!rules(&issues).contains(rule::NO_RESTYLE), "{issues:#?}");
    let raw: Vec<&Issue> = issues
        .iter()
        .filter(|issue| issue.rule == rule::NO_RAW_COLORS)
        .collect();
    assert_eq!(raw.len(), 1, "white is allowed, blue is not: {raw:#?}");
    assert!(raw[0].message.contains("bg-blue-600"));

    let page = artboard(ARTBOARD, 5);
    let as_page = ctx.target(&page);
    assert_eq!(as_page.role, AuthorRole::Page);
    let issues = ctx
        .lint_markup(as_page.as_role(AuthorRole::Definition), SAVE)
        .expect("lint");
    assert!(!rules(&issues).contains(rule::NO_RESTYLE));
}

fn config(rule_id: &str, level: RuleLevel, allow: &[&str]) -> RuleConfig {
    RuleConfig {
        rule: rule_id.to_owned(),
        level,
        allow: allow.iter().map(|class| (*class).to_owned()).collect(),
    }
}

#[test]
fn policy_levels_allow_lists_and_the_strict_gate() {
    let library = library();
    let board = artboard(ARTBOARD, 5);
    let source =
        "<div data-id=\"n_card0001\" className=\"bg-[#2563eb] p-[18px] text-blue-700\">Hi</div>";
    let policy = Policy {
        enforcement: Enforcement::Strict,
        rules: vec![
            config(rule::NO_RAW_COLORS, RuleLevel::Blocking, &["text-blue-700"]),
            config(rule::NO_ARBITRARY_VALUES, RuleLevel::Off, &[]),
        ],
    };
    let ctx = context(&library).with_policy(policy);
    let issues = ctx.lint_markup(ctx.target(&board), source).expect("lint");
    assert_eq!(issues.len(), 1, "{issues:#?}");
    assert_eq!(issues[0].rule, rule::NO_RAW_COLORS);
    assert_eq!(issues[0].severity, Severity::Blocking);
    assert!(issues[0].message.contains("bg-[#2563eb]"));

    let error = strict_gate(Enforcement::Strict, &issues, &CheckStatus::Passed)
        .expect("blocking finding stops a strict write");
    assert_eq!(error.code, ErrorCode::PolicyBlocked);
    assert!(strict_gate(Enforcement::Guided, &issues, &CheckStatus::Passed).is_none());

    let unavailable = CheckStatus::Unavailable(CheckNotRun {
        reason: String::from("lint_runner_missing"),
    });
    let error = strict_gate(Enforcement::Strict, &[], &unavailable).expect("unavailable");
    assert_eq!(error.code, ErrorCode::LintUnavailable);
    assert!(strict_gate(Enforcement::Explore, &[], &unavailable).is_none());
    assert!(strict_gate(Enforcement::Strict, &[], &CheckStatus::Passed).is_none());
}

#[test]
fn the_shadcn_check_is_never_passed_without_the_runner() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let clean = ctx
        .lint_markup(
            ctx.target(&board),
            "<Button data-id=\"n_save0001\" variant=\"primary\">Save</Button>",
        )
        .expect("lint");
    assert!(clean.is_empty(), "{clean:#?}");
    let unavailable = CheckStatus::Unavailable(CheckNotRun {
        reason: String::from("lint_runner_missing"),
    });
    assert_eq!(shadcn_check(&clean, &unavailable), unavailable);
    assert_eq!(
        shadcn_check(&clean, &CheckStatus::Passed),
        CheckStatus::Passed
    );

    let issues = ctx.lint_markup(ctx.target(&board), SAVE).expect("lint");
    assert_eq!(
        shadcn_check(&issues, &CheckStatus::Passed),
        CheckStatus::Failed(CheckFailed { issue_count: 3 })
    );
    assert_eq!(
        shadcn_check(
            &issues,
            &CheckStatus::Failed(CheckFailed { issue_count: 2 })
        ),
        CheckStatus::Failed(CheckFailed { issue_count: 5 })
    );
}

fn instance(id: &str, props: serde_json::Value) -> delight_protocol::Node {
    node(json!({
        "id": id,
        "kind": "instance",
        "name": "Save",
        "props": props,
        "instance": { "componentId": BUTTON, "variants": {}, "props": {} }
    }))
}

#[test]
fn instance_overrides_become_variants() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let save = instance(
        "n_save0001",
        json!({
            "fill": { "kind": "color", "value": "#2563eb" },
            "paddingTop": { "kind": "number", "value": 18, "unit": "px" },
            "widthMode": { "kind": "string", "value": "fill" },
            "x": { "kind": "number", "value": 13, "unit": "px" }
        }),
    );
    let issues = ctx.lint_nodes(ctx.target(&board), &[save], None);
    assert_eq!(
        rules(&issues),
        BTreeSet::from([rule::NO_RESTYLE, rule::NO_RAW_COLORS]),
        "{issues:#?}"
    );
    for issue in &issues {
        assert_eq!(issue.component_id, Some(button_id()));
        assert_eq!(
            issue.root_cause.as_deref(),
            Some("restyle:Button:fill paddingTop")
        );
        let fix = safe_fix(&issue.suggestions).expect("one certain fix");
        assert_eq!(fix.description, "Use Button with variant primary, size lg");
        let [Op::SetInstance(set)] = fix.ops.as_slice() else {
            panic!("expected setInstance, got {:?}", fix.ops);
        };
        assert_eq!(set.node_id, node_id("n_save0001"));
        assert_eq!(
            set.variants,
            BTreeMap::from([
                (String::from("size"), String::from("lg")),
                (String::from("variant"), String::from("primary")),
            ])
        );
        assert_eq!(
            set.reset,
            [PropKey::new("fill"), PropKey::new("paddingTop")]
        );
    }
}

#[test]
fn frames_bind_tokens_and_keep_to_the_scale() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let card = node(json!({
        "id": "n_card0001",
        "name": "Plan card",
        "props": {
            "fill": { "kind": "color", "value": "#2563eb" },
            "gap": { "kind": "number", "value": 16, "unit": "px" },
            "paddingLeft": { "kind": "number", "value": 18, "unit": "px" },
            "paddingTop": { "kind": "number", "value": 12, "unit": "px" }
        }
    }));
    let issues = ctx.lint_nodes(ctx.target(&board), &[card], None);
    assert_eq!(issues.len(), 3, "{issues:#?}");

    let raw = find(&issues, rule::NO_RAW_COLORS);
    assert_eq!(raw.severity, Severity::Warning);
    let fix = safe_fix(&raw.suggestions).expect("bind primary");
    let [Op::PatchNode(patch)] = fix.ops.as_slice() else {
        panic!("expected patchNode, got {:?}", fix.ops);
    };
    assert_eq!(
        patch.set.get(&PropKey::new("fill")),
        Some(&PropValue::Token(delight_protocol::TokenRef {
            variable_id: delight_protocol::VariableId::parse("var_primary1").expect("id"),
        }))
    );

    let detached = find(&issues, rule::DETACHED_VALUE);
    assert_eq!(detached.severity, Severity::Suggestion);
    assert!(detached.message.contains("space-4"), "{}", detached.message);
    assert!(safe_fix(&detached.suggestions).is_some());

    let off_scale = find(&issues, rule::NO_ARBITRARY_VALUES);
    assert!(off_scale.message.contains("paddingLeft"));
    assert_eq!(off_scale.suggestions.len(), 2);
    assert!(safe_fix(&off_scale.suggestions).is_none());
    assert!(off_scale.suggestions[0].description.contains("16px"));
    assert!(off_scale.suggestions[1].description.contains("20px"));
}

#[test]
fn a_frame_named_like_a_component_duplicates_it() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let frame = node(json!({ "id": "n_fake0001", "name": "button" }));
    let issues = ctx.lint_nodes(ctx.target(&board), &[frame], None);
    assert_eq!(issues.len(), 1, "{issues:#?}");
    assert_eq!(issues[0].rule, rule::DUPLICATE_CONTROL);
    assert_eq!(issues[0].severity, Severity::Suggestion);
    assert_eq!(issues[0].component_id, Some(button_id()));

    let markup = ctx
        .lint_markup(
            ctx.target(&board),
            "<button data-id=\"n_fake0002\">Save</button>",
        )
        .expect("lint");
    assert_eq!(rules(&markup), BTreeSet::from([rule::DUPLICATE_CONTROL]));
}

#[test]
fn only_changed_nodes_are_checked() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let red = |id: &str| {
        node(json!({
            "id": id,
            "props": { "fill": { "kind": "color", "value": "#dc2626" } }
        }))
    };
    let nodes = [red("n_first0001"), red("n_second001")];
    assert_eq!(ctx.lint_nodes(ctx.target(&board), &nodes, None).len(), 2);
    let changed = [node_id("n_second001")];
    let issues = ctx.lint_nodes(ctx.target(&board), &nodes, Some(&changed));
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].node_id, Some(node_id("n_second001")));
}

#[test]
fn definitions_are_checked_as_their_authors_wrote_them() {
    let mut library = library();
    library.components = vec![common::fixture_button()];
    {
        let ctx = context(&library);
        let issues = ctx.lint_definitions(None);
        assert!(issues.is_empty(), "{issues:#?}");
    }

    let mut broken: ComponentDefinition =
        serde_json::from_value(common::button(false)).expect("definition");
    broken.base_classes = String::from("inline-flex bg-[#123456] rounded-huge p-[13px]");
    let broken_id = broken.id.clone();
    library.components.push(broken);
    let ctx = context(&library);
    let issues = ctx.lint_definitions(Some(std::slice::from_ref(&broken_id)));
    assert_eq!(
        rules(&issues),
        BTreeSet::from([
            rule::NO_UNKNOWN_CLASSES,
            rule::NO_RAW_COLORS,
            rule::NO_ARBITRARY_VALUES
        ]),
        "{issues:#?}"
    );
    for issue in &issues {
        assert_eq!(issue.component_id.as_ref(), Some(&broken_id));
        assert_eq!(
            issue.artboard_id,
            Some(ArtboardId::parse(SPECIMEN).expect("id"))
        );
        assert_eq!(issue.page_id, None);
        assert_eq!(issue.revision, 3);
    }
    assert_eq!(
        find(&issues, rule::NO_ARBITRARY_VALUES).severity,
        Severity::Suggestion
    );
}

fn run(issues: Vec<Issue>, revision: u64) -> LintRun {
    LintRun {
        source: IssueSource::Delight,
        revision,
        artboard_id: Some(artboard_id()),
        node_ids: None,
        component_ids: None,
        issues,
    }
}

#[test]
fn runs_merge_into_the_issue_list() {
    let library = library();
    let ctx = context(&library);
    let lint = |revision: u64, source: &str| {
        let board = artboard(ARTBOARD, revision);
        ctx.lint_markup(ctx.target(&board), source).expect("lint")
    };
    let none = BTreeSet::new();

    let first = reconcile(Vec::new(), run(lint(5, SAVE), 5), 5, &[], &none);
    assert!(!first.discarded);
    assert_eq!(first.issues.len(), 3);
    let ids: BTreeSet<_> = first.issues.iter().map(|issue| issue.id.clone()).collect();

    // The same findings on a later revision keep their IDs.
    let second = reconcile(first.issues.clone(), run(lint(6, SAVE), 6), 6, &[], &none);
    let again: BTreeSet<_> = second.issues.iter().map(|issue| issue.id.clone()).collect();
    assert_eq!(ids, again);
    assert!(second.issues.iter().all(|issue| issue.revision == 6));

    // A run that checked an older revision is dropped.
    let late = reconcile(second.issues.clone(), run(lint(5, SAVE), 5), 6, &[], &none);
    assert!(late.discarded);
    assert_eq!(late.issues, second.issues);

    // Fixed findings resolve.
    let fixed = "<Button data-id=\"n_save0001\" variant=\"primary\" size=\"lg\">Save</Button>";
    let third = reconcile(second.issues, run(lint(7, fixed), 7), 7, &[], &none);
    assert_eq!(third.issues.len(), 3);
    assert!(
        third
            .issues
            .iter()
            .all(|issue| issue.status == IssueStatus::Resolved)
    );
}

#[test]
fn exceptions_hold_until_the_node_changes() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let source = "<div data-id=\"n_card0001\" className=\"bg-[#2563eb]\">Hi</div>";
    let issues = ctx.lint_markup(ctx.target(&board), source).expect("lint");
    assert_eq!(issues.len(), 1);
    let exception = PolicyException {
        id: ExceptionId::parse("exc_brand0001").expect("id"),
        rule: String::from(rule::NO_RAW_COLORS),
        scope: ExceptionScope {
            node_id: Some(node_id("n_card0001")),
            ..ExceptionScope::default()
        },
        reason: String::from("Brand campaign color."),
        actor_id: ActorId::parse("act_person001").expect("id"),
        revision: 5,
        created_at: String::from(NOW),
    };
    let exceptions = [exception.clone()];

    let card = |edited: u64| {
        node(json!({
            "id": "n_card0001",
            "name": "Card",
            "lastEditedRevision": edited
        }))
    };
    let still = invalidated_exceptions(&exceptions, &issues, &[card(5)], &[]);
    assert!(still.is_empty());
    let merged = reconcile(Vec::new(), run(issues.clone(), 5), 5, &exceptions, &still);
    assert_eq!(merged.issues[0].status, IssueStatus::Excepted);
    assert!(merged.reopened.is_empty());

    let changed = invalidated_exceptions(&exceptions, &issues, &[card(6)], &[]);
    assert_eq!(changed, BTreeSet::from([exception.id.clone()]));
    let board = artboard(ARTBOARD, 6);
    let rerun = ctx.lint_markup(ctx.target(&board), source).expect("lint");
    let merged = reconcile(merged.issues, run(rerun, 6), 6, &exceptions, &changed);
    assert_eq!(merged.issues.len(), 1);
    assert_eq!(merged.issues[0].status, IssueStatus::Open);
    assert_eq!(merged.reopened, [exception.id]);
}

#[test]
fn stale_findings_and_shared_root_causes() {
    let library = library();
    let ctx = context(&library);
    let board = artboard(ARTBOARD, 5);
    let mut issues = ctx.lint_markup(ctx.target(&board), SAVE).expect("lint");

    let groups = group_root_causes(&issues);
    assert_eq!(groups.len(), 1, "{groups:#?}");
    assert_eq!(
        groups[0].root_cause,
        "restyle:Button:bg-blue-600 p-[18px] rounded-full"
    );
    assert_eq!(groups[0].rules.len(), 3);
    assert_eq!(groups[0].issue_ids.len(), 3);
    assert_eq!(groups[0].node_ids, [node_id("n_save0001")]);
    assert_eq!(groups[0].component_id, Some(button_id()));

    assert_eq!(mark_stale(&mut issues, &artboard_id(), 5), 0);
    assert_eq!(mark_stale(&mut issues, &artboard_id(), 6), 3);
    assert!(
        issues
            .iter()
            .all(|issue| issue.status == IssueStatus::Stale)
    );
    // Stale findings still group, so the list shows them once.
    assert_eq!(group_root_causes(&issues).len(), 1);
}
