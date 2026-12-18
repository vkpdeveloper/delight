//! A small JSX tree and a printer that records where each design layer
//! lands in the output, so every element can be traced back to its node.

use delight_protocol::NodeId;

/// Lines longer than this are broken into one attribute per line.
const MAX_WIDTH: usize = 100;

#[derive(Clone, Debug, PartialEq)]
pub enum AttrValue {
    /// `name="value"` (or `name={"value"}` when the value needs escaping).
    Str(String),
    /// `name={expression}`, for numbers and booleans.
    Expr(String),
    /// A bare boolean attribute: `disabled`.
    Flag,
    /// `name={<>...</>}`, for named slots.
    Jsx(Vec<Child>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Attr {
    pub name: String,
    pub value: AttrValue,
}

impl Attr {
    pub fn str(name: impl Into<String>, value: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            value: AttrValue::Str(value.into()),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Element {
    /// The layer this element comes from; `None` for the artboard root.
    pub node: Option<NodeId>,
    pub tag: String,
    pub attrs: Vec<Attr>,
    pub children: Vec<Child>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Child {
    Element(Element),
    /// Text, and the text layer it comes from when it has no element of its
    /// own.
    Text {
        text: String,
        node: Option<NodeId>,
    },
}

/// Where a layer starts in the printed file (1-based).
#[derive(Clone, Debug, PartialEq)]
pub struct Location {
    pub node: NodeId,
    pub line: u32,
    pub column: u32,
    pub element: String,
}

/// JSX text: plain when safe, otherwise a string expression.
pub fn text(value: &str) -> String {
    let risky = value.is_empty()
        || value.starts_with(char::is_whitespace)
        || value.ends_with(char::is_whitespace)
        || value.contains("  ")
        || value
            .chars()
            .any(|c| matches!(c, '{' | '}' | '<' | '>' | '&' | '\n' | '\r' | '\t'));
    if risky {
        format!("{{{}}}", json_string(value))
    } else {
        value.to_owned()
    }
}

fn json_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_owned())
}

fn inline_attr(attr: &Attr) -> Option<String> {
    Some(match &attr.value {
        AttrValue::Str(value) => {
            if value.contains(['"', '&', '\n', '\r', '{', '}']) {
                format!("{}={{{}}}", attr.name, json_string(value))
            } else {
                format!("{}=\"{value}\"", attr.name)
            }
        }
        AttrValue::Expr(expr) => format!("{}={{{expr}}}", attr.name),
        AttrValue::Flag => attr.name.clone(),
        AttrValue::Jsx(_) => return None,
    })
}

#[derive(Default)]
pub struct Printer {
    out: String,
    lines: u32,
    pub locations: Vec<Location>,
}

impl Printer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn finish(self) -> (String, Vec<Location>) {
        (self.out, self.locations)
    }

    pub fn line(&mut self, indent: usize, text: &str) {
        if !text.is_empty() {
            for _ in 0..indent {
                self.out.push_str("  ");
            }
            self.out.push_str(text);
        }
        self.out.push('\n');
        self.lines += 1;
    }

    fn record(&mut self, node: &Option<NodeId>, column: usize, element: &str) {
        if let Some(node) = node {
            self.locations.push(Location {
                node: node.clone(),
                line: self.lines + 1,
                column: column as u32 + 1,
                element: element.to_owned(),
            });
        }
    }

    pub fn child(&mut self, child: &Child, indent: usize) {
        match child {
            Child::Element(element) => self.element(element, indent),
            Child::Text { text: value, node } => {
                self.record(node, indent * 2, "#text");
                self.line(indent, &text(value));
            }
        }
    }

    pub fn element(&mut self, el: &Element, indent: usize) {
        let close = format!("</{}>", el.tag);
        let inline: Option<Vec<String>> = el.attrs.iter().map(inline_attr).collect();
        if let Some(attrs) = inline {
            let open: String = std::iter::once(format!("<{}", el.tag))
                .chain(attrs.iter().map(|a| format!(" {a}")))
                .collect();
            let width = indent * 2 + open.chars().count();
            if width + 3 <= MAX_WIDTH {
                if el.children.is_empty() {
                    self.record(&el.node, indent * 2, &el.tag);
                    self.line(indent, &format!("{open} />"));
                    return;
                }
                if let [Child::Text { text: value, node }] = el.children.as_slice() {
                    let body = text(value);
                    if width + 1 + body.chars().count() + close.len() <= MAX_WIDTH {
                        self.record(&el.node, indent * 2, &el.tag);
                        self.record(node, width + 1, "#text");
                        self.line(indent, &format!("{open}>{body}{close}"));
                        return;
                    }
                }
                self.record(&el.node, indent * 2, &el.tag);
                self.line(indent, &format!("{open}>"));
                for child in &el.children {
                    self.child(child, indent + 1);
                }
                self.line(indent, &close);
                return;
            }
        }
        self.record(&el.node, indent * 2, &el.tag);
        self.line(indent, &format!("<{}", el.tag));
        for attr in &el.attrs {
            match (&attr.value, inline_attr(attr)) {
                (_, Some(text)) => self.line(indent + 1, &text),
                (AttrValue::Jsx(children), None) => {
                    self.line(indent + 1, &format!("{}={{", attr.name));
                    if let [Child::Element(only)] = children.as_slice() {
                        self.element(only, indent + 2);
                    } else {
                        self.line(indent + 2, "<>");
                        for child in children {
                            self.child(child, indent + 3);
                        }
                        self.line(indent + 2, "</>");
                    }
                    self.line(indent + 1, "}");
                }
                (_, None) => {}
            }
        }
        if el.children.is_empty() {
            self.line(indent, "/>");
        } else {
            self.line(indent, ">");
            for child in &el.children {
                self.child(child, indent + 1);
            }
            self.line(indent, &close);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(value: &str) -> Option<NodeId> {
        Some(NodeId::parse(value).unwrap())
    }

    #[test]
    fn escapes_text_and_attributes() {
        assert_eq!(text("Taxes & fees"), "{\"Taxes & fees\"}");
        assert_eq!(text("Current plan"), "Current plan");
        assert_eq!(text("{x}"), "{\"{x}\"}");
        assert_eq!(
            inline_attr(&Attr::str("label", "Say \"hi\"")).unwrap(),
            "label={\"Say \\\"hi\\\"\"}"
        );
    }

    #[test]
    fn records_locations() {
        let tree = Element {
            node: id("n_card0001"),
            tag: "Card".to_owned(),
            attrs: vec![Attr::str("className", "w-full")],
            children: vec![
                Child::Element(Element {
                    node: id("n_titl0001"),
                    tag: "CardTitle".to_owned(),
                    attrs: vec![],
                    children: vec![Child::Text {
                        text: "Plan".to_owned(),
                        node: id("n_text0001"),
                    }],
                }),
                Child::Element(Element {
                    node: id("n_btn00001"),
                    tag: "Button".to_owned(),
                    attrs: vec![Attr {
                        name: "icon".to_owned(),
                        value: AttrValue::Jsx(vec![Child::Element(Element {
                            node: id("n_icon0001"),
                            tag: "span".to_owned(),
                            attrs: vec![],
                            children: vec![],
                        })]),
                    }],
                    children: vec![],
                }),
            ],
        };
        let mut printer = Printer::new();
        printer.element(&tree, 0);
        let (out, locations) = printer.finish();
        assert_eq!(
            out,
            "<Card className=\"w-full\">\n  <CardTitle>Plan</CardTitle>\n  <Button\n    icon={\n      <span />\n    }\n  />\n</Card>\n"
        );
        let at = |n: &str| {
            let l = locations.iter().find(|l| l.node.as_str() == n).unwrap();
            (l.line, l.column)
        };
        assert_eq!(at("n_card0001"), (1, 1));
        assert_eq!(at("n_titl0001"), (2, 3));
        assert_eq!(at("n_text0001"), (2, 14));
        assert_eq!(at("n_btn00001"), (3, 3));
        assert_eq!(at("n_icon0001"), (5, 7));
    }
}
