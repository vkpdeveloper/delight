//! A tolerant reader for the TSX subset, with source spans.
//!
//! The real parser and printer live in the TSX crate (W1-04). Lint needs
//! less than a parser: the elements, their attributes as written, and where
//! each one sits in the source, so findings can point at a line and column,
//! map back to a node through `data-id`, and fixes can rewrite one opening
//! tag while keeping every other byte. It also has to read markup the engine
//! would reject (a `style` prop, a computed `className`) so those can be
//! reported as findings instead of a bare parse error.
//!
//! [`MarkupReader`] is the seam: Wave 2 can swap in the TSX crate.

use std::fmt;

/// A byte range in the source.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

impl Span {
    pub fn contains(&self, offset: usize) -> bool {
        (self.start..self.end).contains(&offset)
    }
}

/// How an attribute's value was written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AttrValue {
    /// `name="text"` or `name='text'`.
    Text(String),
    /// `name={expression}`, holding the expression's source.
    Expression(String),
    /// `name` with no value.
    Bare,
    /// `{...expression}`.
    Spread(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attr {
    /// Empty for a spread.
    pub name: String,
    pub value: AttrValue,
    /// From the start of the name to the end of the value.
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Child {
    Element(Element),
    Text(String),
    /// `{...}` in children, holding its source span.
    Expression(Span),
}

/// One element, with its attributes and children in source order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Element {
    /// Empty for a fragment.
    pub name: String,
    pub attrs: Vec<Attr>,
    pub children: Vec<Child>,
    /// The whole element, opening tag to closing tag.
    pub span: Span,
    /// The opening tag only.
    pub open_tag: Span,
    pub self_closing: bool,
}

/// The `className` of an element.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClassAttr<'e> {
    None,
    /// A static class string.
    Static(&'e str),
    /// Anything that is not one static string, holding its source.
    Dynamic(String),
}

impl Element {
    pub fn attr(&self, name: &str) -> Option<&Attr> {
        self.attrs.iter().find(|attr| attr.name == name)
    }

    /// A text attribute's value.
    pub fn text_attr(&self, name: &str) -> Option<&str> {
        match &self.attr(name)?.value {
            AttrValue::Text(text) => Some(text),
            _ => None,
        }
    }

    /// The `data-id` the element carries, when it names an existing node.
    pub fn data_id(&self) -> Option<&str> {
        self.text_attr("data-id")
    }

    /// Whether the element names a library component (PascalCase).
    pub fn is_component(&self) -> bool {
        self.name.starts_with(|c: char| c.is_ascii_uppercase())
    }

    pub fn class_attr(&self) -> ClassAttr<'_> {
        let Some(attr) = self.attr("className") else {
            return ClassAttr::None;
        };
        match &attr.value {
            AttrValue::Text(text) => ClassAttr::Static(text),
            AttrValue::Expression(source) => match static_string(source) {
                Some(text) => ClassAttr::Static(text),
                None => ClassAttr::Dynamic(source.clone()),
            },
            AttrValue::Bare => ClassAttr::Dynamic(String::from("className")),
            AttrValue::Spread(source) => ClassAttr::Dynamic(source.clone()),
        }
    }

    /// Whether the element has a spread attribute such as `{...props}`.
    pub fn has_spread(&self) -> bool {
        self.attrs
            .iter()
            .any(|attr| matches!(attr.value, AttrValue::Spread(_)))
    }

    /// This element and every element inside it, depth first.
    pub fn walk(&self) -> Vec<&Element> {
        let mut out = vec![self];
        for child in &self.children {
            if let Child::Element(element) = child {
                out.extend(element.walk());
            }
        }
        out
    }

    /// The text written directly inside the element.
    pub fn text(&self) -> String {
        let mut parts = Vec::new();
        for child in &self.children {
            if let Child::Text(text) = child {
                parts.push(text.as_str());
            }
        }
        parts.join(" ")
    }
}

/// `{"a b"}`, `{'a b'}` and `` {`a b`} `` without substitutions are static.
fn static_string(source: &str) -> Option<&str> {
    let source = source.trim();
    for quote in ['"', '\'', '`'] {
        if let Some(inner) = source
            .strip_prefix(quote)
            .and_then(|rest| rest.strip_suffix(quote))
            && !inner.contains(quote)
            && !inner.contains("${")
            && !inner.contains('\\')
        {
            return Some(inner);
        }
    }
    None
}

/// Parsed markup and the source it came from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Markup {
    pub source: String,
    pub roots: Vec<Element>,
}

impl Markup {
    /// Every element, depth first.
    pub fn elements(&self) -> Vec<&Element> {
        self.roots.iter().flat_map(Element::walk).collect()
    }

    /// The source text of a span.
    pub fn slice(&self, span: Span) -> &str {
        &self.source[span.start..span.end]
    }

    /// The 1-based line and column (in characters) of a byte offset.
    pub fn line_col(&self, offset: usize) -> (u32, u32) {
        line_col(&self.source, offset)
    }

    /// The byte offset of a 1-based line and column (in characters).
    pub fn offset_of(&self, line: u32, column: u32) -> Option<usize> {
        offset_of(&self.source, line, column)
    }

    /// The innermost element at `offset` that carries a `data-id`.
    pub fn node_at(&self, offset: usize) -> Option<&Element> {
        let mut best: Option<&Element> = None;
        for element in self.elements() {
            if element.span.contains(offset)
                && element.data_id().is_some()
                && best.is_none_or(|current| element.span.start >= current.span.start)
            {
                best = Some(element);
            }
        }
        best
    }

    /// The element's source with its opening tag rewritten: attributes named
    /// in `remove` are dropped and `insert` (already formatted, such as
    /// `variant="primary" size="lg"`) goes where the first removed attribute
    /// was, or at the end. Children and the closing tag are kept as written.
    pub fn rewrite_open_tag(&self, element: &Element, remove: &[&str], insert: &str) -> String {
        let mut parts: Vec<String> = Vec::new();
        let mut inserted = insert.is_empty();
        for attr in &element.attrs {
            if remove.contains(&attr.name.as_str()) {
                if !inserted {
                    parts.push(insert.to_owned());
                    inserted = true;
                }
                continue;
            }
            parts.push(self.slice(attr.span).to_owned());
        }
        if !inserted {
            parts.push(insert.to_owned());
        }
        let mut out = String::from("<");
        out.push_str(&element.name);
        for part in parts {
            out.push(' ');
            out.push_str(&part);
        }
        if element.self_closing {
            out.push_str(" />");
        } else {
            out.push('>');
        }
        out.push_str(&self.source[element.open_tag.end..element.span.end]);
        out
    }
}

/// Why markup could not be read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarkupError {
    pub message: String,
    pub line: u32,
    pub column: u32,
}

impl fmt::Display for MarkupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} at {}:{}", self.message, self.line, self.column)
    }
}

impl std::error::Error for MarkupError {}

impl MarkupError {
    /// The matching protocol error (`invalid_tsx` with its location).
    pub fn to_protocol_error(&self) -> delight_protocol::ProtocolError {
        let mut error = delight_protocol::ProtocolError::new(
            delight_protocol::ErrorCode::InvalidTsx,
            &self.message,
        )
        .with_next_action("Fix the markup at the reported line and column, then run lint again.");
        error.details.line = Some(self.line);
        error.details.column = Some(self.column);
        error
    }
}

/// Reads markup into elements. The TSX crate can implement this in Wave 2.
pub trait MarkupReader {
    fn read(&self, source: &str) -> Result<Markup, MarkupError>;
}

/// The built-in reader.
#[derive(Clone, Copy, Debug, Default)]
pub struct BuiltinReader;

impl MarkupReader for BuiltinReader {
    fn read(&self, source: &str) -> Result<Markup, MarkupError> {
        parse(source)
    }
}

/// Reads markup with the built-in reader.
pub fn parse(source: &str) -> Result<Markup, MarkupError> {
    let mut parser = Parser {
        src: source,
        pos: 0,
    };
    let children = parser.children(None)?;
    let roots = children
        .into_iter()
        .filter_map(|child| match child {
            Child::Element(element) => Some(element),
            _ => None,
        })
        .collect();
    Ok(Markup {
        source: source.to_owned(),
        roots,
    })
}

fn line_col(source: &str, offset: usize) -> (u32, u32) {
    let offset = offset.min(source.len());
    let before = source.get(..offset).unwrap_or(source);
    let line = before.matches('\n').count() + 1;
    let line_start = before.rfind('\n').map_or(0, |index| index + 1);
    let column = before[line_start..].chars().count() + 1;
    (
        u32::try_from(line).unwrap_or(u32::MAX),
        u32::try_from(column).unwrap_or(u32::MAX),
    )
}

fn offset_of(source: &str, line: u32, column: u32) -> Option<usize> {
    if line == 0 || column == 0 {
        return None;
    }
    let mut line_start = 0;
    for _ in 1..line {
        line_start += source[line_start..].find('\n')? + 1;
    }
    let rest = &source[line_start..];
    let skip = usize::try_from(column - 1).ok()?;
    match rest.char_indices().nth(skip) {
        Some((index, _)) => Some(line_start + index),
        None if rest.chars().count() == skip => Some(line_start + rest.len()),
        None => None,
    }
}

struct Parser<'s> {
    src: &'s str,
    pos: usize,
}

impl<'s> Parser<'s> {
    fn error(&self, message: impl Into<String>, offset: usize) -> MarkupError {
        let (line, column) = line_col(self.src, offset);
        MarkupError {
            message: message.into(),
            line,
            column,
        }
    }

    fn rest(&self) -> &'s str {
        &self.src[self.pos..]
    }

    fn peek(&self) -> Option<char> {
        self.rest().chars().next()
    }

    fn skip_whitespace(&mut self) {
        let rest = self.rest();
        self.pos += rest.len() - rest.trim_start().len();
    }

    /// Children until `</close>` (consumed), or the end of input when
    /// `close` is `None`.
    fn children(&mut self, close: Option<&str>) -> Result<Vec<Child>, MarkupError> {
        let mut children = Vec::new();
        loop {
            let Some(next) = self.peek() else {
                return match close {
                    Some(name) => {
                        Err(self.error(format!("`<{name}>` is never closed"), self.src.len()))
                    }
                    None => Ok(children),
                };
            };
            if self.rest().starts_with("</") {
                let start = self.pos;
                self.pos += 2;
                let name = self.name();
                self.skip_whitespace();
                if self.peek() != Some('>') {
                    return Err(self.error("expected `>` to end the closing tag", self.pos));
                }
                self.pos += 1;
                return match close {
                    Some(expected) if expected == name => Ok(children),
                    Some(expected) => Err(self.error(
                        format!("`</{name}>` does not match the open `<{expected}>`"),
                        start,
                    )),
                    None => Err(self.error(format!("`</{name}>` has no opening tag"), start)),
                };
            }
            match next {
                '<' => children.push(Child::Element(self.element()?)),
                '{' => {
                    let start = self.pos;
                    self.braced()?;
                    children.push(Child::Expression(Span {
                        start,
                        end: self.pos,
                    }));
                }
                _ => {
                    let rest = self.rest();
                    let len = rest.find(['<', '{']).unwrap_or(rest.len());
                    let text = rest[..len].split_whitespace().collect::<Vec<_>>().join(" ");
                    self.pos += len;
                    if !text.is_empty() {
                        children.push(Child::Text(text));
                    }
                }
            }
        }
    }

    fn name(&mut self) -> String {
        let rest = self.rest();
        let len = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':')))
            .unwrap_or(rest.len());
        let name = rest[..len].to_owned();
        self.pos += len;
        name
    }

    fn element(&mut self) -> Result<Element, MarkupError> {
        let start = self.pos;
        self.pos += 1;
        let name = self.name();
        if name.is_empty() && self.peek() != Some('>') {
            return Err(self.error("expected an element name after `<`", start));
        }
        let mut attrs = Vec::new();
        let self_closing = loop {
            self.skip_whitespace();
            let rest = self.rest();
            if rest.starts_with("/>") {
                self.pos += 2;
                break true;
            }
            if rest.starts_with('>') {
                self.pos += 1;
                break false;
            }
            if rest.is_empty() {
                return Err(self.error(format!("`<{name}` is never finished"), start));
            }
            attrs.push(self.attr()?);
        };
        let open_tag = Span {
            start,
            end: self.pos,
        };
        let children = if self_closing {
            Vec::new()
        } else {
            self.children(Some(name.as_str()))?
        };
        Ok(Element {
            name,
            attrs,
            children,
            span: Span {
                start,
                end: self.pos,
            },
            open_tag,
            self_closing,
        })
    }

    fn attr(&mut self) -> Result<Attr, MarkupError> {
        let start = self.pos;
        if self.peek() == Some('{') {
            let inner = self.braced()?;
            let source = inner.trim().trim_start_matches("...").trim().to_owned();
            return Ok(Attr {
                name: String::new(),
                value: AttrValue::Spread(source),
                span: Span {
                    start,
                    end: self.pos,
                },
            });
        }
        let name = self.name();
        if name.is_empty() {
            return Err(self.error("expected an attribute name", start));
        }
        let name_end = self.pos;
        self.skip_whitespace();
        if self.peek() != Some('=') {
            self.pos = name_end;
            return Ok(Attr {
                name,
                value: AttrValue::Bare,
                span: Span {
                    start,
                    end: name_end,
                },
            });
        }
        self.pos += 1;
        self.skip_whitespace();
        let value = match self.peek() {
            Some(quote @ ('"' | '\'')) => {
                let open = self.pos;
                self.pos += 1;
                let Some(len) = self.rest().find(quote) else {
                    return Err(self.error("this attribute value is never closed", open));
                };
                let text = self.rest()[..len].to_owned();
                self.pos += len + 1;
                AttrValue::Text(text)
            }
            Some('{') => AttrValue::Expression(self.braced()?.trim().to_owned()),
            _ => return Err(self.error(format!("expected a value for `{name}`"), self.pos)),
        };
        Ok(Attr {
            name,
            value,
            span: Span {
                start,
                end: self.pos,
            },
        })
    }

    /// Consumes a balanced `{...}` and returns what is inside the braces.
    fn braced(&mut self) -> Result<String, MarkupError> {
        let src = self.src;
        let start = self.pos;
        let mut depth = 0usize;
        let mut chars = src[start..].char_indices();
        while let Some((index, c)) = chars.next() {
            match c {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        self.pos = start + index + 1;
                        return Ok(src[start + 1..start + index].to_owned());
                    }
                }
                '"' | '\'' | '`' => {
                    let mut escaped = false;
                    let mut closed = false;
                    for (_, inner) in chars.by_ref() {
                        if escaped {
                            escaped = false;
                        } else if inner == '\\' {
                            escaped = true;
                        } else if inner == c {
                            closed = true;
                            break;
                        }
                    }
                    if !closed {
                        break;
                    }
                }
                _ => {}
            }
        }
        Err(self.error("this `{` is never closed", start))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_elements_attributes_and_spans() {
        let source = "<Card data-id=\"n_0001aaaa\" className=\"w-full\">\n  <Button variant=\"default\" label={\"Save\"} disabled />\n  Total {count}\n</Card>";
        let markup = parse(source).expect("parse");
        assert_eq!(markup.roots.len(), 1);
        let card = &markup.roots[0];
        assert_eq!(card.name, "Card");
        assert!(card.is_component());
        assert_eq!(card.data_id(), Some("n_0001aaaa"));
        assert_eq!(card.class_attr(), ClassAttr::Static("w-full"));
        let button = card.walk()[1];
        assert_eq!(button.name, "Button");
        assert!(button.self_closing);
        assert_eq!(
            button.attr("label").map(|a| a.value.clone()),
            Some(AttrValue::Expression(String::from("\"Save\"")))
        );
        assert_eq!(
            button.attr("disabled").map(|a| a.value.clone()),
            Some(AttrValue::Bare)
        );
        assert_eq!(card.text(), "Total");
        assert!(matches!(card.children[2], Child::Expression(_)));
        assert_eq!(markup.line_col(button.span.start), (2, 3));
        assert_eq!(markup.offset_of(2, 3), Some(button.span.start));
        assert_eq!(
            markup.node_at(button.span.start).map(|e| e.name.as_str()),
            Some("Card")
        );
    }

    #[test]
    fn reads_markup_the_engine_rejects() {
        let source = "<div className={cn(\"p-4\", active && \"bg-primary\")} style={{ color: \"red\" }} {...rest}>x</div>";
        let markup = parse(source).expect("parse");
        let div = &markup.roots[0];
        assert!(matches!(div.class_attr(), ClassAttr::Dynamic(_)));
        assert!(div.attr("style").is_some());
        assert!(div.has_spread());
    }

    #[test]
    fn reports_unclosed_and_mismatched_tags() {
        let error = parse("<div>\n  <span>x</div>").expect_err("mismatch");
        assert_eq!((error.line, error.column), (2, 10));
        assert!(parse("<div className=\"x>").is_err());
        assert!(parse("<div>").is_err());
    }

    #[test]
    fn rewrites_one_opening_tag() {
        let source = "<Button data-id=\"n_0001aaaa\" className=\"bg-blue-600\">Save</Button>";
        let markup = parse(source).expect("parse");
        let button = &markup.roots[0];
        assert_eq!(
            markup.rewrite_open_tag(button, &["className", "variant"], "variant=\"primary\""),
            "<Button data-id=\"n_0001aaaa\" variant=\"primary\">Save</Button>"
        );
        let markup = parse("<Button className=\"x\" />").expect("parse");
        assert_eq!(
            markup.rewrite_open_tag(&markup.roots[0], &["className"], ""),
            "<Button />"
        );
    }
}
