//! Markup outside the accepted subset fails with a location, the failing
//! snippet and a correction.

mod common;

use common::catalog;
use delight_protocol::{ErrorCode, MAX_TSX_BYTES, ProtocolError};
use delight_tsx::parse;

fn reject(source: &str) -> ProtocolError {
    let error = parse(source, &catalog()).expect_err("markup is rejected");
    assert!(
        error.details.next_action.is_some(),
        "{source}: no correction"
    );
    error
}

fn assert_code(source: &str, code: ErrorCode) -> ProtocolError {
    let error = reject(source);
    assert_eq!(error.code, code, "{source}: {}", error.message);
    assert!(error.details.line.is_some(), "{source}: no line");
    assert!(error.details.column.is_some(), "{source}: no column");
    error
}

#[test]
fn a_computed_class_name_gets_the_contract_error() {
    let source = "<Card>\n  <CardHeader />\n    <CardContent className={cn(\"flex\")} />\n</Card>";
    let error = assert_code(source, ErrorCode::InvalidTsx);
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../protocol/fixtures/error-invalid-tsx.json"
    ))
    .expect("fixture is JSON");
    let expected = &fixture["value"];
    assert_eq!(error.message, expected["message"].as_str().unwrap());
    assert_eq!(
        error.details.next_action.as_deref(),
        expected["nextAction"].as_str()
    );
    assert_eq!(
        (error.details.line, error.details.column),
        (Some(3), Some(18))
    );
    for source in [
        "<div className={`flex ${gap}`} />",
        "<div className={active ? \"a\" : \"b\"} />",
        "<div className={classes} />",
    ] {
        let error = assert_code(source, ErrorCode::InvalidTsx);
        assert_eq!(error.message, expected["message"].as_str().unwrap());
    }
}

#[test]
fn code_and_expressions_are_rejected() {
    for source in [
        "<div {...props} />",
        "<Button {...props} />",
        "<div>{...items}</div>",
        "<div style={{ color: \"red\" }} />",
        "<div class=\"flex\" />",
        "<div key=\"a\" />",
        "<div ref={box} />",
        "<div dangerouslySetInnerHTML={{ __html: \"<b>x</b>\" }} />",
        "<div onMouseEnter={handle} />",
        "<div>{items.map((item) => <p>{item}</p>)}</div>",
        "<div>{useState(0)}</div>",
        "<div>{open && <p>Open</p>}</div>",
        "<div>{name}</div>",
        "<div>{true}</div>",
        "<div>{<p>Hi</p>}</div>",
        "const a = 1;",
        "export default <div />;",
        "function App() { return <div />; }",
        "\"use client\";\n<div />",
        "<style>{\"p { color: red }\"}</style>",
        "<button>Save</button>",
        "<svg:rect />",
        "<ui.Button />",
        "<Card.Header />",
        "<div data-id=\"node-1\" />",
        "<div data-id=\"n_0193f2a4c1d27601\"><p data-id=\"n_0193f2a4c1d27601\">x</p></div>",
        "<div className=\"a\" className=\"b\" />",
        "<div data-name=\"\" />",
        "<div xlink:href=\"#a\" />",
        "<img src=\"https://example.com/cat.png\" alt=\"Cat\" />",
        "<img src=\"asset:ast_0193f2a4c1d27801\">x</img>",
        "<p title=\"Hello\">Hi</p>",
        "<Slot name=\"icon\" />",
        "<div><Slot name=\"icon\"><p>x</p></Slot></div>",
        "<Button><Slot name=\"badge\"><p>x</p></Slot></Button>",
        "<Button><Slot><p>x</p></Slot></Button>",
        "<Card><Slot name=\"icon\" /></Card>",
        "<div>",
        "",
        "   \n  ",
    ] {
        let error = reject(source);
        assert_eq!(
            error.code,
            ErrorCode::InvalidTsx,
            "{source}: {}",
            error.message
        );
    }
}

#[test]
fn component_props_are_checked_against_the_library() {
    let error = assert_code("<Button colour=\"red\" />", ErrorCode::UnknownProperty);
    assert!(error.message.contains("colour"), "{}", error.message);

    let error = assert_code("<Button labell=\"Save\" />", ErrorCode::UnknownProperty);
    assert!(
        error
            .details
            .next_action
            .as_deref()
            .is_some_and(|next| next.contains("`label`")),
        "{:?}",
        error.details.next_action
    );

    for source in [
        "<Button label={3} />",
        "<Button disabled=\"yes\" />",
        "<Button variant={true} />",
        "<Stat value=\"three\" />",
        "<Button type={1} />",
    ] {
        assert_code(source, ErrorCode::TypeMismatch);
    }

    // An option the axis or enum does not have.
    for source in ["<Button variant=\"huge\" />", "<Button type=\"link\" />"] {
        let error = assert_code(source, ErrorCode::InvalidTsx);
        assert!(
            error
                .details
                .next_action
                .as_deref()
                .is_some_and(|next| next.contains("`"))
        );
    }

    assert_code(
        "<>\n  <CardTitle>Hi</CardTitle>\n  <Fooo />\n</>",
        ErrorCode::UnknownComponent,
    );
}

#[test]
fn oversized_markup_is_refused_before_parsing() {
    let source = format!("<p>{}</p>", "a".repeat(MAX_TSX_BYTES));
    let error = parse(&source, &catalog()).expect_err("too large");
    assert_eq!(error.code, ErrorCode::PayloadTooLarge);
    assert!(error.details.next_action.is_some());
}

#[test]
fn syntax_errors_carry_a_location() {
    let error = assert_code("<div>\n  <p>Unclosed\n</div>", ErrorCode::InvalidTsx);
    assert!(
        error.message.starts_with("The markup is not valid TSX"),
        "{}",
        error.message
    );
    assert!(error.details.line.is_some_and(|line| line >= 2));
}

#[test]
fn interactions_outside_the_grammar_are_rejected_with_a_correction() {
    let screen = "ab_0193f2a4c1d27202";
    let layer = "n_0193f2a4c1d27601";
    for (source, message) in [
        (
            format!("<Interaction on=\"click\" navigate=\"{screen}\" />"),
            "belongs to the layer around it",
        ),
        (
            format!("<>\n  <div />\n  <Interaction on=\"click\" navigate=\"{screen}\" />\n</>"),
            "at the top level",
        ),
        (
            format!(
                "<Button>\n  <Slot name=\"icon\">\n    <Interaction on=\"click\" navigate=\"{screen}\" />\n  </Slot>\n</Button>"
            ),
            "directly inside `<Slot>`",
        ),
        (
            format!("<div><Interaction navigate=\"{screen}\" /></div>"),
            "needs `on`",
        ),
        (
            "<div><Interaction on=\"tap\" back /></div>".to_owned(),
            "is not a trigger",
        ),
        (
            "<div><Interaction on=\"click\" /></div>".to_owned(),
            "needs an action",
        ),
        (
            format!("<div><Interaction on=\"click\" back show=\"{layer}\" /></div>"),
            "takes one action",
        ),
        (
            format!("<div><Interaction on=\"click\" show=\"{layer}\" transition=\"push\" /></div>"),
            "does not apply to `show`",
        ),
        (
            format!(
                "<div><Interaction on=\"click\" navigate=\"{screen}\" transition=\"dissolve\" from=\"left\" /></div>"
            ),
            "takes no `from`",
        ),
        (
            format!(
                "<div><Interaction on=\"click\" navigate=\"{screen}\" duration={{300}} /></div>"
            ),
            "needs a `transition`",
        ),
        (
            format!("<div><Interaction on=\"click\" navigate=\"{layer}\" /></div>"),
            "is a layer",
        ),
        (
            "<div><Interaction on=\"click\" navigate=\"ab_nope\" /></div>".to_owned(),
            "not a valid artboard ID",
        ),
        (
            "<div><Interaction on=\"click\" show=\"Hint\" /></div>".to_owned(),
            "takes a layer ID",
        ),
        (
            "<div><Interaction on=\"click\" openUrl=\"javascript:alert(1)\" /></div>".to_owned(),
            "not an address a prototype may open",
        ),
        (
            "<div><Interaction on=\"click\" set=\"variant\" /></div>".to_owned(),
            "needs a `value`",
        ),
        (
            "<div><Interaction on=\"click\" toggle=\"open\" value=\"yes\" /></div>".to_owned(),
            "does not apply to `toggle`",
        ),
        (
            "<div><Interaction on=\"keyDown\" back /></div>".to_owned(),
            "needs a `shortcut`",
        ),
        (
            "<div><Interaction on=\"keyDown\" shortcut=\"Hyper+K\" back /></div>".to_owned(),
            "is not a key or shortcut",
        ),
        (
            "<div><Interaction on=\"click\" shortcut=\"Escape\" back /></div>".to_owned(),
            "only goes with `on=\"keyDown\"`",
        ),
        (
            "<div><Interaction on=\"afterDelay\" delay={70000} back /></div>".to_owned(),
            "whole number of milliseconds",
        ),
        (
            "<div><Interaction on=\"click\" back=\"yes\" /></div>".to_owned(),
            "takes no value",
        ),
        (
            "<div><Interaction on=\"click\" onClick={go} back /></div>".to_owned(),
            "Event handlers",
        ),
        (
            "<div><Interaction on=\"click\" data-id=\"n_0193f2a4c1d27601\" back /></div>"
                .to_owned(),
            "is not a layer",
        ),
        (
            "<div><Interaction on=\"click\" back>Go</Interaction></div>".to_owned(),
            "takes no children",
        ),
        (
            "<div><Interaction on=\"click\" back intent=\"  \" /></div>".to_owned(),
            "`intent` cannot be empty",
        ),
    ] {
        let error = assert_code(&source, ErrorCode::InvalidTsx);
        assert!(
            error.message.contains(message),
            "{source}: {}",
            error.message
        );
    }
}
