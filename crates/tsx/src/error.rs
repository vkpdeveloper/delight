//! Errors with a location, the failing snippet and a correction.

use crate::draft::Location;
use delight_protocol::{ErrorCode, ProtocolError};

/// Longest snippet quoted in an error, in characters.
const SNIPPET_CHARS: usize = 120;

/// Where a byte range of `source` starts, as 1-based line and column.
pub(crate) fn locate(source: &str, start: u32, end: u32) -> Location {
    let start_byte = clamp_to_char_boundary(source, start as usize);
    let before = &source[..start_byte];
    let line = before.matches('\n').count() + 1;
    let line_start = before.rfind('\n').map_or(0, |index| index + 1);
    let column = source[line_start..start_byte].chars().count() + 1;
    Location {
        line: u32::try_from(line).unwrap_or(u32::MAX),
        column: u32::try_from(column).unwrap_or(u32::MAX),
        start,
        end: end.max(start),
    }
}

fn clamp_to_char_boundary(source: &str, mut index: usize) -> usize {
    index = index.min(source.len());
    while !source.is_char_boundary(index) {
        index -= 1;
    }
    index
}

/// The markup between two byte offsets, shortened for an error.
pub(crate) fn snippet(source: &str, location: Location) -> String {
    let start = clamp_to_char_boundary(source, location.start as usize);
    let end = clamp_to_char_boundary(source, location.end as usize).max(start);
    let text = source[start..end].trim();
    if text.chars().count() > SNIPPET_CHARS {
        let mut short: String = text.chars().take(SNIPPET_CHARS).collect();
        short.push('…');
        short
    } else {
        text.to_owned()
    }
}

/// An error about the markup at `location`.
pub(crate) fn at(
    code: ErrorCode,
    source: &str,
    location: Location,
    message: impl Into<String>,
    next_action: impl Into<String>,
) -> ProtocolError {
    let mut error = ProtocolError::new(code, message).with_next_action(next_action);
    error.details.line = Some(location.line);
    error.details.column = Some(location.column);
    let quoted = snippet(source, location);
    if !quoted.is_empty() {
        error.details.snippet = Some(quoted);
    }
    error
}

/// The closest name to `wanted` among `names`, if one is close enough to be
/// a likely typo.
pub(crate) fn closest<'a>(
    wanted: &str,
    names: impl IntoIterator<Item = &'a str>,
) -> Option<&'a str> {
    let wanted_lower = wanted.to_lowercase();
    names
        .into_iter()
        .map(|name| (edit_distance(&wanted_lower, &name.to_lowercase()), name))
        .filter(|(distance, name)| *distance <= (name.chars().count() / 3).max(1))
        .min_by_key(|(distance, _)| *distance)
        .map(|(_, name)| name)
}

/// Lists names for a correction, at most `limit` of them.
pub(crate) fn list(names: &[&str], limit: usize) -> String {
    let mut shown: Vec<String> = names
        .iter()
        .take(limit)
        .map(|name| format!("`{name}`"))
        .collect();
    if names.len() > limit {
        shown.push(format!("and {} more", names.len() - limit));
    }
    shown.join(", ")
}

fn edit_distance(a: &str, b: &str) -> usize {
    let b_chars: Vec<char> = b.chars().collect();
    let mut previous: Vec<usize> = (0..=b_chars.len()).collect();
    for (i, a_char) in a.chars().enumerate() {
        let mut current = vec![i + 1; b_chars.len() + 1];
        for (j, b_char) in b_chars.iter().enumerate() {
            let substitution = previous[j] + usize::from(a_char != *b_char);
            current[j + 1] = substitution.min(previous[j + 1] + 1).min(current[j] + 1);
        }
        previous = current;
    }
    previous[b_chars.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locates_lines_and_columns() {
        let source = "<div>\n  <p>é<b/></p>\n</div>";
        let offset = u32::try_from(source.find("<b/>").unwrap()).unwrap();
        let location = locate(source, offset, offset + 4);
        assert_eq!((location.line, location.column), (2, 7));
        assert_eq!(snippet(source, location), "<b/>");
    }

    #[test]
    fn suggests_close_names() {
        let names = ["Button", "Card", "CardHeader"];
        assert_eq!(closest("Buton", names), Some("Button"));
        assert_eq!(closest("Cardheader", names), Some("CardHeader"));
        assert_eq!(closest("Foo", names), None);
    }
}
