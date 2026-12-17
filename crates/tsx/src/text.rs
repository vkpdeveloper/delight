//! JSX text whitespace and escaping.

/// Applies JSX's whitespace rules to a run of text between tags, as React's
/// compilers do: lines are trimmed where they meet a line break, blank lines
/// are dropped, and the remaining lines are joined with one space. Tabs count
/// as spaces. Returns `None` when nothing is left.
pub(crate) fn clean_jsx_text(raw: &str) -> Option<String> {
    let lines: Vec<&str> = raw
        .split("\r\n")
        .flat_map(|part| part.split(['\n', '\r']))
        .collect();
    let last_non_empty = lines
        .iter()
        .rposition(|line| line.chars().any(|c| c != ' ' && c != '\t'))
        .unwrap_or(0);
    let mut cleaned = String::new();
    for (index, line) in lines.iter().enumerate() {
        let is_first = index == 0;
        let is_last = index + 1 == lines.len();
        let mut piece = line.replace('\t', " ");
        if !is_first {
            piece = piece.trim_start_matches(' ').to_owned();
        }
        if !is_last {
            piece = piece.trim_end_matches(' ').to_owned();
        }
        if !piece.is_empty() {
            if index != last_non_empty {
                piece.push(' ');
            }
            cleaned.push_str(&piece);
        }
    }
    (!cleaned.is_empty()).then_some(cleaned)
}

/// Whether text can be written as plain JSX text and read back unchanged.
/// Anything else is written as a string literal, `{"…"}`.
pub(crate) fn is_plain_text(text: &str) -> bool {
    !text.is_empty()
        && !text.starts_with(char::is_whitespace)
        && !text.ends_with(char::is_whitespace)
        && !text.chars().any(|c| {
            matches!(c, '{' | '}' | '<' | '>' | '&' | '\n' | '\r' | '\t') || c.is_control()
        })
}

/// Text as a JSX child: plain when that reads back unchanged, else a string
/// literal in braces.
pub(crate) fn text_child(text: &str) -> String {
    if is_plain_text(text) {
        text.to_owned()
    } else {
        format!("{{{}}}", string_literal(text))
    }
}

/// A JavaScript string literal for `value`.
pub(crate) fn string_literal(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_owned())
}

/// An attribute value: `"…"` when that reads back unchanged, else a string
/// literal in braces.
pub(crate) fn attribute_value(value: &str) -> String {
    let plain = !value
        .chars()
        .any(|c| matches!(c, '"' | '&' | '\\' | '\n' | '\r' | '\t') || c.is_control());
    if plain {
        format!("\"{value}\"")
    } else {
        format!("{{{}}}", string_literal(value))
    }
}

/// A number as JSX writes it: whole numbers without a fraction.
pub(crate) fn number(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_whitespace_like_react() {
        assert_eq!(
            clean_jsx_text("\n  Hello\n  world\n"),
            Some("Hello world".to_owned())
        );
        assert_eq!(clean_jsx_text("Hello "), Some("Hello ".to_owned()));
        assert_eq!(clean_jsx_text("\n   \n"), None);
        assert_eq!(clean_jsx_text("  a\tb  "), Some("  a b  ".to_owned()));
        assert_eq!(clean_jsx_text("Total:\n    "), Some("Total:".to_owned()));
    }

    #[test]
    fn writes_text_and_attributes_safely() {
        assert_eq!(text_child("Current plan"), "Current plan");
        assert_eq!(text_child("a < b"), "{\"a < b\"}");
        assert_eq!(text_child(" padded"), "{\" padded\"}");
        assert_eq!(text_child(""), "{\"\"}");
        assert_eq!(attribute_value("Plan"), "\"Plan\"");
        assert_eq!(attribute_value("Say \"hi\""), "{\"Say \\\"hi\\\"\"}");
        assert_eq!(number(3.0), "3");
        assert_eq!(number(-1.5), "-1.5");
    }
}
