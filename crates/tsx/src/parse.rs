//! TSX in the accepted subset to node drafts.

mod interaction;

use crate::SLOT_ELEMENT;
use crate::catalog::{Catalog, ComponentInfo};
use crate::draft::{InteractionDraft, Location, NodeDraft};
use crate::error::{at, closest, list, locate};
use crate::text::{clean_jsx_text, number};
use delight_protocol::{
    ALLOWED_TAGS, AssetId, ComponentPropType, DEFAULT_SLOT, ErrorCode, INTERACTION_ELEMENT,
    InstanceData, MAX_TSX_BYTES, NodeId, NodeKind, ProtocolError, ScalarValue,
};
use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Expression, JSXAttribute, JSXAttributeItem, JSXAttributeName, JSXAttributeValue, JSXChild,
    JSXElement, JSXElementName, Program, Statement, UnaryOperator,
};
use oxc_parser::Source;
use oxc_span::{GetSpan, SourceType, Span};
use std::collections::{BTreeMap, HashSet};

/// Parses markup in the accepted TSX subset into drafts, one per top-level
/// element. Several top-level elements go inside a fragment, `<>…</>`.
///
/// Components are checked against `catalog`: an unknown name fails with
/// `unknown_component`, a prop the component does not declare with
/// `unknown_property` and a value of the wrong type with `type_mismatch`.
/// Anything outside the subset (scripts, event handlers, `import`, spreads,
/// `style`, expressions other than literals) fails with `invalid_tsx`. Every
/// error carries the line and column, the failing snippet and a correction.
/// Markup over [`MAX_TSX_BYTES`] fails with `payload_too_large`.
pub fn parse(source: &str, catalog: &Catalog) -> Result<Vec<NodeDraft>, ProtocolError> {
    if source.len() > MAX_TSX_BYTES {
        return Err(ProtocolError::new(
            ErrorCode::PayloadTooLarge,
            format!(
                "The markup is {} bytes; one op may carry at most {MAX_TSX_BYTES} bytes of TSX.",
                source.len()
            ),
        )
        .with_next_action("Split the markup into several insertTsx ops."));
    }
    let parser = Parser {
        source,
        catalog,
        ids: HashSet::new(),
    };
    if source.trim().is_empty() {
        return Err(parser.error(
            Span::new(0, 0),
            "The markup is empty.",
            "Write at least one element, such as `<div className=\"flex\" />`.",
        ));
    }
    let allocator = Allocator::default();
    let parsed = Source::from_str(source, SourceType::tsx(), &allocator).parse();
    if let Some(diagnostic) = parsed.diagnostics.errors().next() {
        let label = diagnostic
            .labels
            .iter()
            .find(|label| label.primary())
            .or_else(|| diagnostic.labels.first());
        let span = label.map_or(Span::new(0, 0), |label| label.span());
        let next = diagnostic.help.as_deref().map_or_else(
            || "Fix the markup at this position and retry.".to_owned(),
            |help| format!("{}.", help.trim_end_matches('.')),
        );
        return Err(parser.error(
            span,
            format!(
                "The markup is not valid TSX: {}.",
                diagnostic.message.trim_end_matches('.')
            ),
            next,
        ));
    }
    if parsed.fatal_error {
        return Err(parser.error(
            Span::new(0, 0),
            "The markup could not be parsed.",
            "Fix the markup and retry.",
        ));
    }
    let mut parser = parser;
    parser.program(&parsed.program)
}

/// A literal value inside markup.
enum Literal {
    String(String),
    Number(f64),
    Bool(bool),
}

impl Literal {
    fn describe(&self) -> &'static str {
        match self {
            Self::String(_) => "a string",
            Self::Number(_) => "a number",
            Self::Bool(_) => "a boolean",
        }
    }
}

/// A child before it becomes a draft.
enum Item {
    Text(String, Location),
    Node(Box<NodeDraft>),
    /// `<Slot name="…">` and what fills it.
    Slot(String, Vec<Item>),
    /// `<Interaction …/>`, which belongs to the element around it.
    Interaction(Box<InteractionDraft>),
}

/// Takes the `<Interaction>` elements out of an element's children.
fn split_interactions(items: Vec<Item>) -> (Vec<InteractionDraft>, Vec<Item>) {
    let mut interactions = Vec::new();
    let mut rest = Vec::with_capacity(items.len());
    for item in items {
        match item {
            Item::Interaction(draft) => interactions.push(*draft),
            other => rest.push(other),
        }
    }
    (interactions, rest)
}

struct Parser<'s> {
    source: &'s str,
    catalog: &'s Catalog,
    /// `data-id`s seen so far, to reject one used twice.
    ids: HashSet<NodeId>,
}

/// Attributes every element and instance accepts.
const COMMON_ATTRIBUTES: &str = "`className`, `data-id`, `data-name` and `aria-label`";

impl Parser<'_> {
    fn location(&self, span: Span) -> Location {
        locate(self.source, span.start, span.end)
    }

    fn error(
        &self,
        span: Span,
        message: impl Into<String>,
        next_action: impl Into<String>,
    ) -> ProtocolError {
        self.error_with(ErrorCode::InvalidTsx, span, message, next_action)
    }

    fn error_with(
        &self,
        code: ErrorCode,
        span: Span,
        message: impl Into<String>,
        next_action: impl Into<String>,
    ) -> ProtocolError {
        at(code, self.source, self.location(span), message, next_action)
    }

    fn program(&mut self, program: &Program<'_>) -> Result<Vec<NodeDraft>, ProtocolError> {
        if let Some(hashbang) = &program.hashbang {
            return Err(self.error(
                hashbang.span,
                "A `#!` line is not markup.",
                "Remove the line and keep only elements.",
            ));
        }
        if let Some(directive) = program.directives.first() {
            return Err(self.error(
                directive.span,
                "A string on its own is not markup.",
                "Put text inside an element, such as `<p>Text</p>`.",
            ));
        }
        let mut drafts = Vec::new();
        for statement in &program.body {
            match statement {
                Statement::ExpressionStatement(statement) => {
                    self.root(&statement.expression, &mut drafts)?;
                }
                Statement::EmptyStatement(_) => {}
                other if other.is_module_declaration() => {
                    return Err(self.error(
                        other.span(),
                        "`import` and `export` are not accepted: markup is never run.",
                        "Remove the statement and use the library's components by name, such as `<Button />`.",
                    ));
                }
                other => {
                    return Err(self.error(
                        other.span(),
                        "Only markup is accepted, not code.",
                        "Write one element, or several inside a fragment `<>…</>`.",
                    ));
                }
            }
        }
        if drafts.is_empty() {
            return Err(self.error(
                program.span,
                "The markup has no elements.",
                "Write at least one element, such as `<div className=\"flex\" />`.",
            ));
        }
        Ok(drafts)
    }

    fn root(
        &mut self,
        expression: &Expression<'_>,
        drafts: &mut Vec<NodeDraft>,
    ) -> Result<(), ProtocolError> {
        match expression {
            Expression::ParenthesizedExpression(inner) => self.root(&inner.expression, drafts),
            Expression::JSXElement(element) => {
                drafts.push(self.element(element)?);
                Ok(())
            }
            Expression::JSXFragment(fragment) => {
                let items = self.children(&fragment.children, None)?;
                drafts.extend(self.drafts_from(items, None)?);
                Ok(())
            }
            other => Err(self.reject_expression(other)),
        }
    }

    /// Turns parsed children into drafts. Inside an instance, each child
    /// fills the default slot unless a `<Slot>` names another.
    fn drafts_from(
        &self,
        items: Vec<Item>,
        slot: Option<&str>,
    ) -> Result<Vec<NodeDraft>, ProtocolError> {
        let mut drafts = Vec::with_capacity(items.len());
        for item in items {
            match item {
                Item::Text(text, location) => {
                    let mut draft = NodeDraft::new(NodeKind::Text);
                    draft.text = Some(text);
                    draft.slot = slot.map(str::to_owned);
                    draft.location = location;
                    drafts.push(draft);
                }
                Item::Node(draft) => {
                    let mut draft = *draft;
                    draft.slot = slot.map(str::to_owned);
                    drafts.push(draft);
                }
                Item::Slot(name, items) => {
                    drafts.extend(self.drafts_from(items, Some(name.as_str()))?)
                }
                Item::Interaction(draft) => {
                    let place = match slot {
                        Some(_) => "directly inside `<Slot>`",
                        None => "at the top level",
                    };
                    return Err(at(
                        ErrorCode::InvalidTsx,
                        self.source,
                        draft.location,
                        format!(
                            "`<{INTERACTION_ELEMENT}>` belongs to the layer around it, so it \
                             cannot stand {place}."
                        ),
                        "Put it inside the element people act on, such as `<Button label=\"Pay\"><Interaction on=\"click\" navigate=\"ab_…\" /></Button>`.",
                    ));
                }
            }
        }
        Ok(drafts)
    }

    fn children(
        &mut self,
        children: &[JSXChild<'_>],
        instance: Option<&ComponentInfo>,
    ) -> Result<Vec<Item>, ProtocolError> {
        let mut items = Vec::new();
        for child in children {
            match child {
                JSXChild::Text(text) => {
                    if let Some(cleaned) = clean_jsx_text(text.value.as_str()) {
                        items.push(Item::Text(cleaned, self.location(text.span)));
                    }
                }
                JSXChild::Element(element) => {
                    let name = element.opening_element.name.to_string();
                    if name == INTERACTION_ELEMENT {
                        items.push(Item::Interaction(Box::new(self.interaction(element)?)));
                    } else if name == SLOT_ELEMENT {
                        let Some(info) = instance else {
                            return Err(self.error(
                                element.opening_element.span,
                                "`<Slot>` can only be a direct child of a component instance.",
                                "Move the `<Slot>` inside the component whose slot it fills, or remove it.",
                            ));
                        };
                        items.push(self.slot(element, info)?);
                    } else {
                        items.push(Item::Node(Box::new(self.element(element)?)));
                    }
                }
                JSXChild::Fragment(fragment) => {
                    items.extend(self.children(&fragment.children, instance)?);
                }
                JSXChild::ExpressionContainer(container) => {
                    let Some(expression) = container.expression.as_expression() else {
                        // `{/* a comment */}`
                        continue;
                    };
                    let location = self.location(container.span);
                    match self.literal(expression)? {
                        Literal::String(text) => items.push(Item::Text(text, location)),
                        Literal::Number(value) => items.push(Item::Text(number(value), location)),
                        Literal::Bool(_) => {
                            return Err(self.error(
                                container.span,
                                "A boolean shows nothing as a child.",
                                "Remove it, or write the text you want shown.",
                            ));
                        }
                    }
                }
                JSXChild::Spread(spread) => {
                    return Err(self.error(
                        spread.span,
                        "Spread children are not accepted.",
                        "Write each child element out.",
                    ));
                }
            }
        }
        Ok(items)
    }

    fn slot(
        &mut self,
        element: &JSXElement<'_>,
        info: &ComponentInfo,
    ) -> Result<Item, ProtocolError> {
        let opening = &element.opening_element;
        let mut name = None;
        for attribute in &opening.attributes {
            let attribute = self.attribute(attribute)?;
            match self.attribute_name(attribute)? {
                "name" => name = Some(self.string_attribute(attribute, "name")?),
                other => {
                    return Err(self.error(
                        attribute.span,
                        format!("`<Slot>` takes only `name`, not `{other}`."),
                        "Remove the attribute; put it on the element inside the slot.",
                    ));
                }
            }
        }
        let Some(name) = name else {
            return Err(self.error(
                opening.span,
                "`<Slot>` needs a `name`.",
                "Name the slot it fills, such as `<Slot name=\"icon\">`.",
            ));
        };
        if !info.has_slot(&name) {
            let slots: Vec<&str> = info.slots.iter().map(String::as_str).collect();
            let next = if slots.is_empty() {
                format!(
                    "`{}` has only the default slot; put the children straight inside it.",
                    info.name
                )
            } else {
                format!("Use one of its slots: {}.", list(&slots, 12))
            };
            return Err(self.error(
                opening.span,
                format!("`{}` has no slot `{name}`.", info.name),
                next,
            ));
        }
        let items = self.children(&element.children, None)?;
        Ok(Item::Slot(name, items))
    }

    fn element(&mut self, element: &JSXElement<'_>) -> Result<NodeDraft, ProtocolError> {
        let opening = &element.opening_element;
        let name = opening.name.to_string();
        match &opening.name {
            JSXElementName::Identifier(_) | JSXElementName::IdentifierReference(_) => {}
            JSXElementName::NamespacedName(_) => {
                return Err(self.error(
                    opening.span,
                    format!("Namespaced elements such as `<{name}>` are not accepted."),
                    "Use a layout element such as `div`, or a library component.",
                ));
            }
            JSXElementName::MemberExpression(_) | JSXElementName::ThisExpression(_) => {
                return Err(self.error(
                    opening.span,
                    format!("`<{name}>` is not accepted."),
                    "Use the component's own name from the library, such as `<CardHeader>`.",
                ));
            }
        }
        if let Some(arguments) = &opening.type_arguments {
            return Err(self.error(
                arguments.span,
                "Type arguments are not accepted in markup.",
                "Remove the `<…>` after the element name.",
            ));
        }
        if name == SLOT_ELEMENT {
            return Err(self.error(
                opening.span,
                "`<Slot>` can only be a direct child of a component instance.",
                "Move the `<Slot>` inside the component whose slot it fills, or remove it.",
            ));
        }
        if name == INTERACTION_ELEMENT {
            return Err(self.error(
                opening.span,
                format!(
                    "`<{INTERACTION_ELEMENT}>` belongs to the layer around it, so it cannot \
                     stand on its own."
                ),
                "Put it inside the element people act on, such as `<Button label=\"Pay\"><Interaction on=\"click\" navigate=\"ab_…\" /></Button>`.",
            ));
        }
        if name.starts_with(|c: char| c.is_ascii_lowercase()) {
            self.layout_element(element, &name)
        } else {
            self.instance(element, &name)
        }
    }

    fn layout_element(
        &mut self,
        element: &JSXElement<'_>,
        tag: &str,
    ) -> Result<NodeDraft, ProtocolError> {
        let opening = &element.opening_element;
        if !ALLOWED_TAGS.contains(&tag) {
            let message = match tag {
                "script" => "Scripts are not accepted: markup is never run.".to_owned(),
                "style" => "`<style>` is not accepted; style elements with `className`.".to_owned(),
                _ => format!("`<{tag}>` is not an accepted element."),
            };
            return Err(self.error(
                opening.span,
                message,
                format!(
                    "Use a layout element ({}) or a library component.",
                    list(ALLOWED_TAGS, 12)
                ),
            ));
        }
        let is_image = tag == "img";
        let mut draft = NodeDraft::new(NodeKind::Frame);
        draft.tag = Some(tag.to_owned());
        draft.location = self.location(opening.span);
        let mut seen = HashSet::new();
        for attribute in &opening.attributes {
            let attribute = self.attribute(attribute)?;
            let name = self.attribute_name(attribute)?;
            self.check_unique(attribute, name, &mut seen)?;
            if self.common_attribute(attribute, name, &mut draft)? {
                continue;
            }
            match name {
                "src" if is_image => {
                    let value = self.string_attribute(attribute, "src")?;
                    let asset = value
                        .strip_prefix("asset:")
                        .and_then(|id| AssetId::parse(id).ok());
                    let Some(asset) = asset else {
                        return Err(self.error(
                            attribute.span,
                            format!("`src=\"{value}\"` does not name a library asset."),
                            "Add the image to the library and write `src=\"asset:ast_…\"` with its ID.",
                        ));
                    };
                    draft.asset_id = Some(asset);
                }
                "alt" if is_image => {
                    let value = self.string_attribute(attribute, "alt")?;
                    draft.attributes.insert("alt".to_owned(), value);
                }
                _ => {
                    let accepted = if is_image {
                        format!("{COMMON_ATTRIBUTES}, `src` and `alt`")
                    } else {
                        COMMON_ATTRIBUTES.to_owned()
                    };
                    return Err(self.error(
                        attribute.span,
                        format!("`{name}` is not accepted on `<{tag}>`."),
                        format!("Remove it. Elements accept {accepted}."),
                    ));
                }
            }
        }

        let items = self.children(&element.children, None)?;
        let (interactions, items) = split_interactions(items);
        draft.interactions = interactions;
        if is_image {
            if !items.is_empty() {
                return Err(self.error(
                    opening.span,
                    "`<img>` cannot have children.",
                    "Close it as `<img … />` and put the children in a sibling element.",
                ));
            }
            draft.kind = NodeKind::Image;
            return Ok(draft);
        }
        // An element that holds only text is a text node.
        if !items.is_empty() && items.iter().all(|item| matches!(item, Item::Text(..))) {
            let mut text = String::new();
            for item in items {
                if let Item::Text(piece, _) = item {
                    text.push_str(&piece);
                }
            }
            draft.kind = NodeKind::Text;
            draft.text = Some(text);
            return Ok(draft);
        }
        draft.children = self.drafts_from(items, None)?;
        Ok(draft)
    }

    fn instance(
        &mut self,
        element: &JSXElement<'_>,
        name: &str,
    ) -> Result<NodeDraft, ProtocolError> {
        let opening = &element.opening_element;
        let catalog = self.catalog;
        let Some(info) = catalog.get(name) else {
            return Err(self.unknown_component(opening.span, name));
        };
        let mut draft = NodeDraft::new(NodeKind::Instance);
        draft.component = Some(info.name.clone());
        draft.location = self.location(opening.span);
        let mut variants = BTreeMap::new();
        let mut props = BTreeMap::new();
        let mut seen = HashSet::new();
        for attribute in &opening.attributes {
            let attribute = self.attribute(attribute)?;
            let prop = self.attribute_name(attribute)?;
            self.check_unique(attribute, prop, &mut seen)?;
            if self.common_attribute(attribute, prop, &mut draft)? {
                continue;
            }
            if let Some(options) = info.variant(prop) {
                let value = match self.attribute_literal(attribute)? {
                    Literal::String(value) => value,
                    other => {
                        return Err(self.error_with(
                            ErrorCode::TypeMismatch,
                            attribute.span,
                            format!(
                                "`{prop}` on `{name}` takes an option name, not {}.",
                                other.describe()
                            ),
                            format!("Write one of: {}.", quoted_options(options)),
                        ));
                    }
                };
                if !options.contains(&value) {
                    return Err(self.error(
                        attribute.span,
                        format!("`{name}` has no {prop} `{value}`."),
                        format!("Use one of: {}.", quoted_options(options)),
                    ));
                }
                variants.insert(prop.to_owned(), value);
            } else if let Some(property) = info.property(prop) {
                let literal = self.attribute_literal(attribute)?;
                let value = match (property.prop_type, literal) {
                    (ComponentPropType::String, Literal::String(value)) => {
                        ScalarValue::String(value)
                    }
                    (ComponentPropType::Number, Literal::Number(value)) => {
                        ScalarValue::Number(value)
                    }
                    (ComponentPropType::Boolean, Literal::Bool(value)) => ScalarValue::Bool(value),
                    (ComponentPropType::Enum, Literal::String(value)) => {
                        if !property.options.contains(&value) {
                            return Err(self.error(
                                attribute.span,
                                format!("`{prop}` on `{name}` cannot be `{value}`."),
                                format!("Use one of: {}.", quoted_options(&property.options)),
                            ));
                        }
                        ScalarValue::String(value)
                    }
                    (expected, literal) => {
                        let (wanted, example) = match expected {
                            ComponentPropType::String => ("a string", format!("{prop}=\"…\"")),
                            ComponentPropType::Number => ("a number", format!("{prop}={{3}}")),
                            ComponentPropType::Boolean => {
                                ("a boolean", format!("{prop} or {prop}={{false}}"))
                            }
                            ComponentPropType::Enum => (
                                "one of its options",
                                format!(
                                    "{prop}=\"{}\"",
                                    property.options.first().map_or("…", String::as_str)
                                ),
                            ),
                        };
                        return Err(self.error_with(
                            ErrorCode::TypeMismatch,
                            attribute.span,
                            format!(
                                "`{prop}` on `{name}` takes {wanted}, not {}.",
                                literal.describe()
                            ),
                            format!("Write it as `{example}`."),
                        ));
                    }
                };
                props.insert(prop.to_owned(), value);
            } else {
                return Err(self.unknown_attribute(attribute, prop, info));
            }
        }
        draft.instance = Some(InstanceData {
            component_id: info.id.clone(),
            variants,
            props,
        });
        let items = self.children(&element.children, Some(info))?;
        let (interactions, items) = split_interactions(items);
        draft.interactions = interactions;
        draft.children = self.drafts_from(items, Some(DEFAULT_SLOT))?;
        Ok(draft)
    }

    /// Handles `data-id`, `data-name`, `className` and `aria-label`, and
    /// rejects attributes no element accepts. Returns whether the attribute
    /// was handled.
    fn common_attribute(
        &mut self,
        attribute: &JSXAttribute<'_>,
        name: &str,
        draft: &mut NodeDraft,
    ) -> Result<bool, ProtocolError> {
        match name {
            "data-id" => {
                let value = self.string_attribute(attribute, "data-id")?;
                let Ok(id) = NodeId::parse(&value) else {
                    return Err(self.error(
                        attribute.span,
                        format!("`{value}` is not a node ID."),
                        "Keep the data-id that read returned, or leave it out on a new element.",
                    ));
                };
                if !self.ids.insert(id.clone()) {
                    return Err(self.error(
                        attribute.span,
                        format!("The data-id `{id}` is used twice."),
                        "Give each element its own data-id, or leave it out on new elements.",
                    ));
                }
                draft.id = Some(id);
            }
            "data-name" => {
                let value = self.string_attribute(attribute, "data-name")?;
                if value.trim().is_empty() {
                    return Err(self.error(
                        attribute.span,
                        "`data-name` cannot be empty.",
                        "Give the layer a name, or leave `data-name` out.",
                    ));
                }
                draft.name = Some(value);
            }
            "className" => {
                let value = self.string_attribute(attribute, "className")?;
                draft.class_name = (!value.trim().is_empty()).then_some(value);
            }
            "aria-label" => {
                let value = self.string_attribute(attribute, "aria-label")?;
                draft.attributes.insert("ariaLabel".to_owned(), value);
            }
            "class" => {
                return Err(self.error(
                    attribute.span,
                    "`class` is not accepted.",
                    "Write `className` instead.",
                ));
            }
            "style" => {
                return Err(self.error(
                    attribute.span,
                    "`style` props are not accepted.",
                    "Style the element with Tailwind classes in `className`.",
                ));
            }
            "key" | "ref" | "dangerouslySetInnerHTML" => {
                return Err(self.error(
                    attribute.span,
                    format!("`{name}` is not accepted: markup is never run."),
                    "Remove it.",
                ));
            }
            _ if is_event_handler(name) => {
                return Err(self.error(
                    attribute.span,
                    format!("Event handlers such as `{name}` are not accepted: markup is never run."),
                    "Remove the handler; describe interactive states with component variants instead.",
                ));
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    fn check_unique<'n>(
        &self,
        attribute: &JSXAttribute<'_>,
        name: &'n str,
        seen: &mut HashSet<&'n str>,
    ) -> Result<(), ProtocolError> {
        if seen.insert(name) {
            Ok(())
        } else {
            Err(self.error(
                attribute.span,
                format!("`{name}` is given twice."),
                "Keep one of them.",
            ))
        }
    }

    fn attribute<'b, 'a>(
        &self,
        item: &'b JSXAttributeItem<'a>,
    ) -> Result<&'b JSXAttribute<'a>, ProtocolError> {
        match item {
            JSXAttributeItem::Attribute(attribute) => Ok(attribute),
            JSXAttributeItem::SpreadAttribute(spread) => Err(self.error(
                spread.span,
                "Spread props are not accepted.",
                "Write each prop out as a literal, such as `variant=\"secondary\"`.",
            )),
        }
    }

    fn attribute_name<'b>(
        &self,
        attribute: &'b JSXAttribute<'_>,
    ) -> Result<&'b str, ProtocolError> {
        match &attribute.name {
            JSXAttributeName::Identifier(identifier) => Ok(identifier.name.as_str()),
            JSXAttributeName::NamespacedName(name) => Err(self.error(
                attribute.span,
                format!("Namespaced attributes such as `{name}` are not accepted."),
                "Remove it.",
            )),
        }
    }

    /// An attribute that must be one static string.
    fn string_attribute(
        &self,
        attribute: &JSXAttribute<'_>,
        name: &str,
    ) -> Result<String, ProtocolError> {
        let literal = match &attribute.value {
            Some(JSXAttributeValue::StringLiteral(literal)) => {
                return self.js_string(literal.value.as_str(), literal.span);
            }
            Some(JSXAttributeValue::ExpressionContainer(container)) => container
                .expression
                .as_expression()
                .and_then(|expression| self.literal(expression).ok()),
            _ => None,
        };
        match literal {
            Some(Literal::String(value)) => Ok(value),
            _ if name == "className" => Err(self.error(
                attribute.span,
                "Expressions are not allowed in className; use one static string.",
                "Replace the expression with a static class string and retry.",
            )),
            _ => Err(self.error(
                attribute.span,
                format!("`{name}` must be one static string."),
                format!("Write it as `{name}=\"…\"`."),
            )),
        }
    }

    /// An attribute's literal value. A bare attribute, `disabled`, is `true`.
    fn attribute_literal(&self, attribute: &JSXAttribute<'_>) -> Result<Literal, ProtocolError> {
        match &attribute.value {
            None => Ok(Literal::Bool(true)),
            Some(JSXAttributeValue::StringLiteral(literal)) => self
                .js_string(literal.value.as_str(), literal.span)
                .map(Literal::String),
            Some(JSXAttributeValue::ExpressionContainer(container)) => {
                match container.expression.as_expression() {
                    Some(expression) => self.literal(expression),
                    None => Err(self.error(
                        container.span,
                        "Empty braces are not a value.",
                        "Write a string, number or boolean literal.",
                    )),
                }
            }
            Some(JSXAttributeValue::Element(element)) => Err(self.error(
                element.span,
                "Elements are not accepted as prop values.",
                "Put the element inside the component, in a `<Slot>` if it fills a named slot.",
            )),
            Some(JSXAttributeValue::Fragment(fragment)) => Err(self.error(
                fragment.span,
                "Fragments are not accepted as prop values.",
                "Put the elements inside the component instead.",
            )),
        }
    }

    fn js_string(&self, value: Option<&str>, span: Span) -> Result<String, ProtocolError> {
        value.map(str::to_owned).ok_or_else(|| {
            self.error(
                span,
                "The string holds an unpaired surrogate.",
                "Write the text as plain Unicode.",
            )
        })
    }

    /// The value of a string, number or boolean literal; any other
    /// expression is rejected with the reason.
    fn literal(&self, expression: &Expression<'_>) -> Result<Literal, ProtocolError> {
        match expression {
            Expression::StringLiteral(literal) => self
                .js_string(literal.value.as_str(), literal.span)
                .map(Literal::String),
            Expression::NumericLiteral(literal) => Ok(Literal::Number(literal.value)),
            Expression::BooleanLiteral(literal) => Ok(Literal::Bool(literal.value)),
            Expression::TemplateLiteral(template) if template.expressions.is_empty() => {
                let cooked = template
                    .quasis
                    .first()
                    .and_then(|quasi| quasi.value.cooked)
                    .and_then(|cooked| cooked.as_str());
                self.js_string(cooked, template.span).map(Literal::String)
            }
            Expression::UnaryExpression(unary)
                if unary.operator == UnaryOperator::UnaryNegation =>
            {
                match &unary.argument {
                    Expression::NumericLiteral(literal) => Ok(Literal::Number(-literal.value)),
                    _ => Err(self.reject_expression(expression)),
                }
            }
            Expression::ParenthesizedExpression(inner) => self.literal(&inner.expression),
            other => Err(self.reject_expression(other)),
        }
    }

    fn reject_expression(&self, expression: &Expression<'_>) -> ProtocolError {
        let (message, next) = match expression {
            Expression::ImportExpression(_) => (
                "Dynamic `import()` is not accepted: markup is never run.".to_owned(),
                "Remove the import and use the library's components by name, such as `<Button />`.",
            ),
            Expression::ArrowFunctionExpression(_) | Expression::FunctionExpression(_) => (
                "Functions and event handlers are not accepted: markup is never run.".to_owned(),
                "Remove the function; describe interactive states with component variants instead.",
            ),
            Expression::CallExpression(_)
            | Expression::NewExpression(_)
            | Expression::TaggedTemplateExpression(_) => (
                "Function calls, including hooks, are not accepted: markup is never run."
                    .to_owned(),
                "Replace the call with a string, number or boolean literal.",
            ),
            Expression::ConditionalExpression(_) | Expression::LogicalExpression(_) => (
                "Conditional expressions are not accepted.".to_owned(),
                "Write one static value; show other states as variants or on another artboard.",
            ),
            Expression::Identifier(identifier) => (
                format!(
                    "The variable `{}` is not accepted: markup has no variables.",
                    identifier.name.as_str()
                ),
                "Write the value as a string, number or boolean literal.",
            ),
            Expression::TemplateLiteral(_) => (
                "Template strings with `${…}` are not accepted.".to_owned(),
                "Write one static string.",
            ),
            Expression::JSXElement(_) | Expression::JSXFragment(_) => (
                "Elements inside braces are not accepted.".to_owned(),
                "Write the element directly, without braces.",
            ),
            Expression::ObjectExpression(_) | Expression::ArrayExpression(_) => (
                "Objects and arrays are not accepted.".to_owned(),
                "Write each value as a separate literal prop.",
            ),
            _ => (
                "Only string, number and boolean literals are accepted inside braces.".to_owned(),
                "Replace the expression with a literal.",
            ),
        };
        self.error(expression.span(), message, next)
    }

    fn unknown_component(&self, span: Span, name: &str) -> ProtocolError {
        let names: Vec<&str> = self.catalog.names().collect();
        let next = match closest(name, names.iter().copied()) {
            Some(suggestion) => format!(
                "Did you mean `{suggestion}`? Use a component from the library, or a lowercase element such as `div`."
            ),
            None if names.is_empty() => "The library has no components yet: use lowercase elements such as `div`, or create the component first.".to_owned(),
            None => format!(
                "Use one of the library's components ({}), or a lowercase element such as `div`.",
                list(&names, 12)
            ),
        };
        self.error_with(
            ErrorCode::UnknownComponent,
            span,
            format!("`<{name}>` is not a component in this project's library."),
            next,
        )
    }

    fn unknown_attribute(
        &self,
        attribute: &JSXAttribute<'_>,
        prop: &str,
        info: &ComponentInfo,
    ) -> ProtocolError {
        let accepted = info.accepted_props();
        let next = match closest(prop, accepted.iter().copied()) {
            Some(suggestion) => format!("Did you mean `{suggestion}`?"),
            None if accepted.is_empty() => format!(
                "`{}` takes no props besides {COMMON_ATTRIBUTES}.",
                info.name
            ),
            None => format!(
                "Use its props ({}) or {COMMON_ATTRIBUTES}.",
                list(&accepted, 12)
            ),
        };
        self.error_with(
            ErrorCode::UnknownProperty,
            attribute.span,
            format!("`{}` has no prop `{prop}`.", info.name),
            next,
        )
    }
}

fn is_event_handler(name: &str) -> bool {
    name.strip_prefix("on")
        .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_uppercase()))
}

fn quoted_options(options: &[String]) -> String {
    let names: Vec<&str> = options.iter().map(String::as_str).collect();
    list(&names, 12)
}
