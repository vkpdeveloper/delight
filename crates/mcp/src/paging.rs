//! Cursor paging for large results.
//!
//! A cursor is an opaque string the tool returned as `nextCursor`; the agent
//! passes it back unchanged as `cursor` to get the next page. Cursors here
//! encode an offset into a stable ordering, prefixed with the list they
//! belong to so one list's cursor cannot be used on another.

use crate::util::invalid_request;
use delight_protocol::ProtocolError;

/// One page of `items` and the cursor for the next page, if any.
pub struct PageOf<T> {
    pub items: Vec<T>,
    pub next_cursor: Option<String>,
}

/// Takes one page of `items` for the list named `list`.
pub fn paginate<T>(
    list: &str,
    items: Vec<T>,
    cursor: Option<&str>,
    limit: usize,
) -> Result<PageOf<T>, ProtocolError> {
    let offset = match cursor {
        Some(cursor) => decode(list, cursor)?,
        None => 0,
    };
    let limit = limit.max(1);
    let total = items.len();
    let items: Vec<T> = items.into_iter().skip(offset).take(limit).collect();
    let end = offset + items.len();
    let next_cursor = (end < total).then(|| encode(list, end));
    Ok(PageOf { items, next_cursor })
}

/// The cursor for `offset` in the list named `list`.
pub fn encode(list: &str, offset: usize) -> String {
    format!("{list}.{offset}")
}

/// The offset a cursor for the list named `list` points at.
pub fn decode(list: &str, cursor: &str) -> Result<usize, ProtocolError> {
    cursor
        .strip_prefix(list)
        .and_then(|rest| rest.strip_prefix('.'))
        .and_then(|offset| offset.parse().ok())
        .ok_or_else(|| {
            let mut error = invalid_request(
                "cursor",
                format!("`{cursor}` is not a cursor from this list."),
            );
            error.details.next_action =
                Some("Pass back the `nextCursor` of the previous answer unchanged.".into());
            error
        })
}

/// A limit from the input, defaulting to `default` and capped at `max`.
pub fn limit(requested: Option<u32>, default: usize, max: usize) -> usize {
    requested.map_or(default, |limit| (limit as usize).clamp(1, max))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_through_a_list() {
        let first = paginate("find", (0..5).collect(), None, 2).unwrap();
        assert_eq!(first.items, vec![0, 1]);
        let cursor = first.next_cursor.unwrap();
        let second = paginate("find", (0..5).collect(), Some(&cursor), 2).unwrap();
        assert_eq!(second.items, vec![2, 3]);
        let third = paginate("find", (0..5).collect(), second.next_cursor.as_deref(), 2).unwrap();
        assert_eq!(third.items, vec![4]);
        assert!(third.next_cursor.is_none());
    }

    #[test]
    fn rejects_a_cursor_from_another_list() {
        assert!(paginate("find", vec![1, 2, 3], Some("history.1"), 2).is_err());
        assert!(paginate("find", vec![1, 2, 3], Some("find.x"), 2).is_err());
    }
}
