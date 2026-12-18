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
