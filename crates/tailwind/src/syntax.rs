//! Splitting a class into its variants, utility, value and modifier, as
//! Tailwind v4 writes them: `md:hover:-top-2`, `bg-primary/90`,
//! `p-[18px]`, `w-(--sidebar-width)`, `text-sm/6`.

use delight_protocol::BREAKPOINTS;

/// A class split into variants and the utility.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClassSyntax {
    /// Every variant prefix, in order (`md`, `hover`).
    pub variants: Vec<String>,
    /// A leading or trailing `!`.
    pub important: bool,
    /// A leading `-`, as in `-top-2`.
    pub negative: bool,
    /// The utility without variants, `!` or `-`, such as `bg-primary/90`.
    pub utility: String,
}

/// Splits `text` at `separator` where it is not inside brackets or
/// parentheses.
fn split_top_level(text: &str, separator: char) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    for (index, ch) in text.char_indices() {
        match ch {
            '[' | '(' => depth += 1,
            ']' | ')' => depth -= 1,
            c if c == separator && depth == 0 => {
                parts.push(&text[start..index]);
                start = index + ch.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}

/// Splits a class, or returns `None` when it is not a well-formed class.
pub fn split_class(class: &str) -> Option<ClassSyntax> {
    if class.is_empty() || class.chars().any(char::is_whitespace) {
        return None;
    }
    let mut parts = split_top_level(class, ':');
    let last = parts.pop()?;
    if parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    let mut utility = last;
    let mut important = false;
    if let Some(rest) = utility.strip_prefix('!') {
        utility = rest;
        important = true;
    } else if let Some(rest) = utility.strip_suffix('!') {
        utility = rest;
        important = true;
    }
    let mut negative = false;
    if let Some(rest) = utility.strip_prefix('-') {
        utility = rest;
        negative = true;
    }
    if utility.is_empty() || !utility.starts_with(|c: char| c.is_ascii_alphanumeric()) {
        return None;
    }
    Some(ClassSyntax {
        variants: parts.into_iter().map(str::to_owned).collect(),
        important,
        negative,
        utility: utility.to_owned(),
    })
}

/// Whether a variant is a responsive breakpoint (`sm` to `2xl`).
pub fn is_breakpoint(variant: &str) -> bool {
    BREAKPOINTS.iter().any(|(name, _)| *name == variant)
}

const STATE_VARIANTS: &[&str] = &[
    "hover",
    "focus",
    "focus-visible",
    "focus-within",
    "active",
    "visited",
    "target",
    "disabled",
    "enabled",
    "checked",
    "indeterminate",
    "default",
    "required",
    "optional",
    "valid",
    "invalid",
    "user-valid",
    "user-invalid",
    "in-range",
    "out-of-range",
    "placeholder-shown",
    "autofill",
    "read-only",
    "open",
    "inert",
    "first",
    "last",
    "only",
    "odd",
    "even",
    "first-of-type",
    "last-of-type",
    "only-of-type",
    "empty",
    "dark",
    "motion-safe",
    "motion-reduce",
    "contrast-more",
    "contrast-less",
    "print",
    "portrait",
    "landscape",
    "ltr",
    "rtl",
    "forced-colors",
    "starting",
    "before",
    "after",
    "placeholder",
    "file",
    "marker",
    "selection",
    "first-line",
    "first-letter",
    "backdrop",
    "details-content",
    "*",
    "**",
];

const STATE_VARIANT_PREFIXES: &[&str] = &[
    "group-",
    "peer-",
    "aria-",
    "data-",
    "has-",
    "not-",
    "in-",
    "supports-",
    "nth-",
    "max-",
    "min-",
    "@",
];

/// Whether a variant is a state, pseudo-element or media variant Tailwind
/// knows (`hover`, `dark`, `aria-invalid`, `data-[state=open]`, `[&>svg]`).
pub fn is_state_variant(variant: &str) -> bool {
    STATE_VARIANTS.contains(&variant)
        || (variant.starts_with('[') && variant.ends_with(']'))
        || STATE_VARIANT_PREFIXES
            .iter()
            .any(|prefix| variant.len() > prefix.len() && variant.starts_with(prefix))
}

/// A utility's value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Value {
    /// A theme name or bare number: `4`, `primary`, `1.5`, `2xl`.
    Named(String),
    /// `[...]`, with underscores turned into spaces and an optional type
    /// hint (`[length:12px]`).
    Arbitrary { hint: Option<String>, body: String },
    /// `(--name)` or `(hint:--name)`: a CSS variable.
    Var { hint: Option<String>, name: String },
}

/// Splits a type hint such as `length:` off the front of an arbitrary value.
fn split_hint(text: &str) -> (Option<String>, &str) {
    if let Some((hint, rest)) = text.split_once(':')
        && !hint.is_empty()
        && hint.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
    {
        return (Some(hint.to_owned()), rest);
    }
    (None, text)
}

/// Parses a value written after a utility root.
pub fn parse_value(text: &str) -> Option<Value> {
    if let Some(inner) = text.strip_prefix('[').and_then(|t| t.strip_suffix(']')) {
        if inner.is_empty() {
            return None;
        }
        let (hint, body) = split_hint(inner);
        if body.is_empty() {
            return None;
        }
        return Some(Value::Arbitrary {
            hint,
            body: body.replace('_', " "),
        });
    }
    if let Some(inner) = text.strip_prefix('(').and_then(|t| t.strip_suffix(')')) {
        let (hint, name) = split_hint(inner);
        if !name.starts_with("--") || name.len() < 3 {
            return None;
        }
        return Some(Value::Var {
            hint,
            name: name.to_owned(),
        });
    }
    let valid = !text.is_empty()
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.' || b == b'_');
    valid.then(|| Value::Named(text.to_owned()))
}

/// Splits `value/modifier` at its last top-level slash.
pub fn split_modifier(text: &str) -> (&str, Option<&str>) {
    let parts = split_top_level(text, '/');
    if parts.len() < 2 {
        return (text, None);
    }
    let modifier = parts[parts.len() - 1];
    let value = &text[..text.len() - modifier.len() - 1];
    (value, Some(modifier))
}

/// The value of `var(--name)`, if the text is exactly that.
pub fn css_var(text: &str) -> Option<&str> {
    let name = text.trim().strip_prefix("var(")?.strip_suffix(')')?.trim();
    name.starts_with("--").then_some(name)
}
