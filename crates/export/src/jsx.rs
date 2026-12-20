//! A small JSX tree and a printer that records where each design layer
//! lands in the output, so every element can be traced back to its node.

use delight_protocol::NodeId;

/// The line width Prettier and Biome format to.
const MAX_WIDTH: usize = 80;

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
    /// `name={(params) => statement}`, such as an event handler. Several
    /// statements, or `block`, give it a body of its own lines:
    /// `name={(params) => {` ... `}}`.
    Arrow {
        params: String,
        statements: Vec<String>,
        block: bool,
    },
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
    /// `{condition && <element />}`: a layer shown only while `condition`
    /// holds, such as one a prototype interaction shows or hides.
    Conditional {
        condition: String,
        child: Box<Child>,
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
        AttrValue::Arrow {
            params,
            statements,
            block,
        } => match statements.as_slice() {
            [only] if !block => format!("{}={{({params}) => {only}}}", attr.name),
            _ => return None,
        },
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
            Child::Conditional { condition, child } => self.conditional(condition, child, indent),
        }
    }

    /// `{condition && <element />}` on one line when it fits, otherwise
    /// with the element on its own lines inside `{condition && (` ... `)}`.
    fn conditional(&mut self, condition: &str, child: &Child, indent: usize) {
        let prefix = format!("{{{condition} && ");
        let column = indent * 2;
        match child {
            Child::Element(el) => {
                if let Some(flat) = flat_element(el) {
                    let width = column + prefix.chars().count() + flat.chars().count() + 1;
                    if width <= MAX_WIDTH {
                        let at = column + prefix.chars().count();
                        self.record(&el.node, at, &el.tag);
                        self.record_inline_slots(el, at);
                        self.line(indent, &format!("{prefix}{flat}}}"));
                        return;
                    }
                }
            }
            Child::Text { text: value, node } => {
                self.record(node, column + prefix.chars().count(), "#text");
                self.line(indent, &format!("{prefix}{}}}", json_string(value)));
                return;
            }
            Child::Conditional { .. } => {}
        }
        self.line(indent, &format!("{prefix}("));
        self.child(child, indent + 1);
        self.line(indent, ")}");
    }

    /// Prints an element the way Prettier and Biome lay out JSX, so the
    /// output passes a formatter check: one line when it fits in 80 columns,
    /// otherwise one attribute per line, and children on their own lines when
    /// an element holds other elements or has several attributes.
    pub fn element(&mut self, el: &Element, indent: usize) {
        let close = format!("</{}>", el.tag);
        let column = indent * 2;
        let attrs: Option<Vec<String>> = el.attrs.iter().map(|a| flat_attr(a, column)).collect();
        let open = attrs.map(|attrs| {
            std::iter::once(format!("<{}", el.tag))
                .chain(attrs.iter().map(|a| format!(" {a}")))
                .collect::<String>()
        });
        // A lone string attribute never breaks onto its own line.
        let lone_string = matches!(
            el.attrs.as_slice(),
            [Attr {
                value: AttrValue::Str(_),
                ..
            }]
        );

        if let Some(open) = &open {
            let width = column + open.chars().count();
            if el.children.is_empty() {
                if width + 3 <= MAX_WIDTH || lone_string {
                    self.record(&el.node, column, &el.tag);
                    self.record_inline_slots(el, column);
                    self.line(indent, &format!("{open} />"));
                    return;
                }
            } else if width < MAX_WIDTH || lone_string {
                if let [Child::Text { text: value, node }] = el.children.as_slice()
                    && el.attrs.len() <= 1
                {
                    let body = text(value);
                    if width + 1 + body.chars().count() + close.len() <= MAX_WIDTH {
                        self.record(&el.node, column, &el.tag);
                        self.record_inline_slots(el, column);
                        self.record(node, width + 1, "#text");
                        self.line(indent, &format!("{open}>{body}{close}"));
                        return;
                    }
                }
                self.record(&el.node, column, &el.tag);
                self.record_inline_slots(el, column);
                self.line(indent, &format!("{open}>"));
                self.children(&el.children, indent + 1);
                self.line(indent, &close);
                return;
            }
        }

        self.record(&el.node, column, &el.tag);
        self.line(indent, &format!("<{}", el.tag));
        for attr in &el.attrs {
            let attr_column = (indent + 1) * 2;
            match (&attr.value, flat_attr(attr, attr_column)) {
                (_, Some(text)) => {
                    if let Some(only) = slot_element(attr) {
                        let at = attr_column + attr.name.chars().count() + 2;
                        self.record(&only.node, at, &only.tag);
                    }
                    self.line(indent + 1, &text);
                }
                (AttrValue::Jsx(children), None) => {
                    self.line(indent + 1, &format!("{}={{", attr.name));
                    if let [Child::Element(only)] = children.as_slice() {
                        self.element(only, indent + 2);
                    } else {
                        self.line(indent + 2, "<>");
                        self.children(children, indent + 3);
                        self.line(indent + 2, "</>");
                    }
                    self.line(indent + 1, "}");
                }
                (
                    AttrValue::Arrow {
                        params, statements, ..
                    },
                    None,
                ) => {
                    self.line(indent + 1, &format!("{}={{({params}) => {{", attr.name));
                    for statement in statements {
                        self.line(indent + 2, &format!("{statement};"));
                    }
                    self.line(indent + 1, "}}");
                }
                (_, None) => {}
            }
        }
        if el.children.is_empty() {
            self.line(indent, "/>");
        } else {
            self.line(indent, ">");
            self.children(&el.children, indent + 1);
            self.line(indent, &close);
        }
    }

    /// Records the elements of slots printed inline on an opening tag that
    /// starts at `column`.
    fn record_inline_slots(&mut self, el: &Element, column: usize) {
        let mut at = column + 1 + el.tag.chars().count();
        for attr in &el.attrs {
            at += 1;
            let Some(text) = flat_attr(attr, column) else {
                continue;
            };
            if let Some(only) = slot_element(attr) {
                self.record(&only.node, at + attr.name.chars().count() + 2, &only.tag);
            }
            at += text.chars().count();
        }
    }

    fn children(&mut self, children: &[Child], indent: usize) {
        for child in children {
            match child {
                Child::Text { text: value, node } if text(value) == *value => {
                    self.fill(value, node, indent);
                }
                _ => self.child(child, indent),
            }
        }
    }

    /// Plain text on as few lines as fit, broken between words.
    fn fill(&mut self, value: &str, node: &Option<NodeId>, indent: usize) {
        self.record(node, indent * 2, "#text");
        let room = MAX_WIDTH.saturating_sub(indent * 2);
        let mut line = String::new();
        for word in value.split(' ') {
            if !line.is_empty() && line.chars().count() + 1 + word.chars().count() > room {
                self.line(indent, &line);
                line.clear();
            }
            if !line.is_empty() {
                line.push(' ');
            }
            line.push_str(word);
        }
        self.line(indent, &line);
    }
}

/// The one element a slot attribute holds, if that's what it holds.
fn slot_element(attr: &Attr) -> Option<&Element> {
    match &attr.value {
        AttrValue::Jsx(children) => match children.as_slice() {
            [Child::Element(only)] => Some(only),
            _ => None,
        },
        _ => None,
    }
}

/// An attribute on one line, or `None` when it holds JSX that doesn't fit.
fn flat_attr(attr: &Attr, column: usize) -> Option<String> {
    if let AttrValue::Jsx(children) = &attr.value {
        let [Child::Element(only)] = children.as_slice() else {
            return None;
        };
        let inner = flat_element(only)?;
        let text = format!("{}={{{inner}}}", attr.name);
        return (column + text.chars().count() <= MAX_WIDTH).then_some(text);
    }
    inline_attr(attr)
}

/// An element with no children of its own on one line, if it can be.
fn flat_element(el: &Element) -> Option<String> {
    if !el.children.is_empty() {
        return None;
    }
    let attrs: Option<Vec<String>> = el.attrs.iter().map(inline_attr).collect();
    let attrs = attrs?;
    Some(
        std::iter::once(format!("<{}", el.tag))
            .chain(attrs.iter().map(|a| format!(" {a}")))
            .chain(std::iter::once(" />".to_owned()))
            .collect(),
    )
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
            "<Card className=\"w-full\">\n  <CardTitle>Plan</CardTitle>\n  <Button icon={<span />} />\n</Card>\n"
        );
        let at = |n: &str| {
            let l = locations.iter().find(|l| l.node.as_str() == n).unwrap();
            (l.line, l.column)
        };
        assert_eq!(at("n_card0001"), (1, 1));
        assert_eq!(at("n_titl0001"), (2, 3));
        assert_eq!(at("n_text0001"), (2, 14));
        assert_eq!(at("n_btn00001"), (3, 3));
        assert_eq!(at("n_icon0001"), (3, 17));
    }

    fn el(tag: &str, attrs: Vec<Attr>, children: Vec<Child>) -> Element {
        Element {
            node: None,
            tag: tag.to_owned(),
            attrs,
            children,
        }
    }

    fn print(el: &Element) -> String {
        let mut printer = Printer::new();
        printer.element(el, 0);
        printer.finish().0
    }

    fn words(text: &str) -> Vec<Child> {
        vec![Child::Text {
            text: text.to_owned(),
            node: None,
        }]
    }

    #[test]
    fn lays_out_like_the_formatter() {
        // Several attributes put the text on its own line.
        assert_eq!(
            print(&el(
                "Button",
                vec![Attr::str("variant", "outline"), Attr::str("size", "lg")],
                words("Save")
            )),
            "<Button variant=\"outline\" size=\"lg\">\n  Save\n</Button>\n"
        );
        // A lone string attribute stays on the tag, however long.
        let long = "flex ".repeat(20);
        let long = long.trim_end();
        assert_eq!(
            print(&el("div", vec![Attr::str("className", long)], vec![])),
            format!("<div className=\"{long}\" />\n")
        );
        // Attributes that don't fit go one per line.
        let out = print(&el(
            "Input",
            vec![
                Attr::str("id", "card-number-field"),
                Attr::str("placeholder", "1234 5678 9012 3456"),
                Attr::str("aria-label", "Card number"),
            ],
            vec![],
        ));
        assert_eq!(
            out,
            "<Input\n  id=\"card-number-field\"\n  placeholder=\"1234 5678 9012 3456\"\n  aria-label=\"Card number\"\n/>\n"
        );
        // Long text fills lines between words.
        let sentence = "word ".repeat(30);
        let out = print(&el("p", vec![], words(sentence.trim_end())));
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines[0], "<p>");
        assert!(
            lines[1..lines.len() - 1]
                .iter()
                .all(|l| l.len() <= 80 && l.starts_with("  word"))
        );
        assert_eq!(lines[lines.len() - 1], "</p>");
    }

    fn handler(statements: &[&str]) -> Attr {
        Attr {
            name: "onClick".to_owned(),
            value: AttrValue::Arrow {
                params: String::new(),
                statements: statements.iter().map(|s| (*s).to_owned()).collect(),
                block: false,
            },
        }
    }

    #[test]
    fn prints_handlers_and_conditions() {
        assert_eq!(
            print(&el("button", vec![handler(&["setOpen(true)"])], vec![])),
            "<button onClick={() => setOpen(true)} />\n"
        );
        assert_eq!(
            print(&el(
                "button",
                vec![handler(&["setOpen(true)", "onPay?.()"])],
                words("Pay")
            )),
            "<button\n  onClick={() => {\n    setOpen(true);\n    onPay?.();\n  }}\n>\n  Pay\n</button>\n"
        );
        let block = Attr {
            name: "ref".to_owned(),
            value: AttrValue::Arrow {
                params: "element".to_owned(),
                statements: vec!["menuRef.current = element".to_owned()],
                block: true,
            },
        };
        assert_eq!(
            print(&el("nav", vec![block], vec![])),
            "<nav\n  ref={(element) => {\n    menuRef.current = element;\n  }}\n/>\n"
        );

        let menu = |children: Vec<Child>| Child::Conditional {
            condition: "menuVisible".to_owned(),
            child: Box::new(Child::Element(Element {
                node: id("n_menu0001"),
                tag: "nav".to_owned(),
                attrs: vec![],
                children,
            })),
        };
        let mut printer = Printer::new();
        printer.child(&menu(vec![]), 1);
        let (out, locations) = printer.finish();
        assert_eq!(out, "  {menuVisible && <nav />}\n");
        assert_eq!((locations[0].line, locations[0].column), (1, 19));

        let mut printer = Printer::new();
        printer.child(&menu(words("Menu")), 0);
        let (out, locations) = printer.finish();
        assert_eq!(out, "{menuVisible && (\n  <nav>Menu</nav>\n)}\n");
        assert_eq!((locations[0].line, locations[0].column), (2, 3));
    }
}
