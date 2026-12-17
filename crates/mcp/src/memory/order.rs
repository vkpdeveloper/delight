//! Fractional order keys for the stand-in: siblings sort by their key as
//! byte strings, and a key can always be made between two others.

const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";

fn digit(byte: u8) -> usize {
    DIGITS.iter().position(|d| *d == byte).unwrap_or(0)
}

/// A key strictly between `a` and `b` (`a` may be empty for "before
/// everything", `b` absent for "after everything"). Keys never end in `0`.
pub fn key_between(a: &str, b: Option<&str>) -> String {
    match b {
        Some(b) if b > a => midpoint(a.as_bytes(), Some(b.as_bytes())),
        _ => midpoint(a.as_bytes(), None),
    }
}

fn midpoint(a: &[u8], b: Option<&[u8]>) -> String {
    if let Some(b) = b {
        let mut common = 0;
        while common < b.len() && a.get(common).copied().unwrap_or(b'0') == b[common] {
            common += 1;
        }
        if common > 0 {
            let prefix = String::from_utf8_lossy(&b[..common]).into_owned();
            let rest_a = a.get(common..).unwrap_or(&[]);
            return prefix + &midpoint(rest_a, Some(&b[common..]));
        }
    }
    let digit_a = a.first().map_or(0, |byte| digit(*byte));
    let digit_b = match b {
        Some(b) => b.first().map_or(DIGITS.len(), |byte| digit(*byte)),
        None => DIGITS.len(),
    };
    if digit_b - digit_a > 1 {
        let middle = (digit_a + digit_b).div_ceil(2);
        return (DIGITS[middle] as char).to_string();
    }
    match b {
        Some(b) if b.len() > 1 => (b[0] as char).to_string(),
        _ => {
            let rest_a = a.get(1..).unwrap_or(&[]);
            format!("{}{}", DIGITS[digit_a] as char, midpoint(rest_a, None))
        }
    }
}

/// `count` keys in order after `after` (or from the start).
pub fn keys_after(after: Option<&str>, before: Option<&str>, count: usize) -> Vec<String> {
    let mut keys = Vec::with_capacity(count);
    let mut previous = after.unwrap_or("").to_owned();
    for _ in 0..count {
        let key = key_between(&previous, before);
        previous.clone_from(&key);
        keys.push(key);
    }
    keys
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_sort_between_their_neighbours() {
        let first = key_between("", None);
        let after = key_between(&first, None);
        assert!(after > first);
        let between = key_between(&first, Some(&after));
        assert!(
            between > first && between < after,
            "{first} {between} {after}"
        );
        let before = key_between("", Some(&first));
        assert!(before < first && !before.is_empty());
        let many = keys_after(Some(&first), Some(&after), 20);
        let mut sorted = many.clone();
        sorted.sort();
        assert_eq!(many, sorted);
        assert!(
            many.iter()
                .all(|key| key.as_str() > first.as_str() && key.as_str() < after.as_str())
        );
    }
}
