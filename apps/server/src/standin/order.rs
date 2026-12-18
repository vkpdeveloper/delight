//! Fractional order keys, as in the `fractional-indexing` package with base
//! 62 digits. A key sorts between its neighbours as a byte string, so a node
//! is inserted or moved without renumbering its siblings.

const DIGITS: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ZERO: u8 = b'0';
const SMALLEST_INTEGER: &str = "A00000000000000000000000000";

fn digit(byte: u8) -> usize {
    DIGITS.iter().position(|&d| d == byte).unwrap_or(0)
}

/// A key strictly between two fraction parts (`a < b`; `b` `None` means 1).
fn midpoint(a: &[u8], b: Option<&[u8]>) -> Vec<u8> {
    if let Some(b) = b {
        let mut n = 0;
        while n < b.len() && a.get(n).copied().unwrap_or(ZERO) == b[n] {
            n += 1;
        }
        if n > 0 {
            let mut key = b[..n].to_vec();
            key.extend(midpoint(a.get(n..).unwrap_or(&[]), Some(&b[n..])));
            return key;
        }
    }
    let digit_a = a.first().map_or(0, |&d| digit(d));
    let digit_b = b.map_or(DIGITS.len(), |b| {
        b.first().map_or(DIGITS.len(), |&d| digit(d))
    });
    if digit_b > digit_a + 1 {
        return vec![DIGITS[(digit_a + digit_b).div_ceil(2)]];
    }
    match b {
        Some(b) if b.len() > 1 => b[..1].to_vec(),
        _ => {
            let mut key = vec![DIGITS[digit_a]];
            key.extend(midpoint(a.get(1..).unwrap_or(&[]), None));
            key
        }
    }
}

fn integer_length(head: u8) -> Option<usize> {
    match head {
        b'a'..=b'z' => Some((head - b'a') as usize + 2),
        b'A'..=b'Z' => Some((b'Z' - head) as usize + 2),
        _ => None,
    }
}

fn split(key: &str) -> Option<(&str, &str)> {
    let length = integer_length(*key.as_bytes().first()?)?;
    (length <= key.len()).then(|| key.split_at(length))
}

fn increment(integer: &str) -> Option<String> {
    let bytes = integer.as_bytes();
    let head = bytes[0];
    let mut digits = bytes[1..].to_vec();
    let mut carry = true;
    for d in digits.iter_mut().rev() {
        let next = digit(*d) + 1;
        if next == DIGITS.len() {
            *d = ZERO;
        } else {
            *d = DIGITS[next];
            carry = false;
            break;
        }
    }
    if !carry {
        return Some(format!(
            "{}{}",
            head as char,
            String::from_utf8(digits).ok()?
        ));
    }
    match head {
        b'Z' => Some("a0".into()),
        b'z' => None,
        _ => {
            let head = head + 1;
            if head > b'a' {
                digits.push(ZERO);
            } else {
                digits.pop();
            }
            Some(format!(
                "{}{}",
                head as char,
                String::from_utf8(digits).ok()?
            ))
        }
    }
}

fn decrement(integer: &str) -> Option<String> {
    let bytes = integer.as_bytes();
    let head = bytes[0];
    let mut digits = bytes[1..].to_vec();
    let mut borrow = true;
    for d in digits.iter_mut().rev() {
        let index = digit(*d);
        if index == 0 {
            *d = DIGITS[DIGITS.len() - 1];
        } else {
            *d = DIGITS[index - 1];
            borrow = false;
            break;
        }
    }
    if !borrow {
        return Some(format!(
            "{}{}",
            head as char,
            String::from_utf8(digits).ok()?
        ));
    }
    match head {
        b'a' => Some("Zz".into()),
        b'A' => None,
        _ => {
            let head = head - 1;
            if head < b'Z' {
                digits.push(DIGITS[DIGITS.len() - 1]);
            } else {
                digits.pop();
            }
            Some(format!(
                "{}{}",
                head as char,
                String::from_utf8(digits).ok()?
            ))
        }
    }
}

/// A key that sorts after `a` and before `b`. `None` means no neighbour on
/// that side. Keys must come from this function.
pub fn between(a: Option<&str>, b: Option<&str>) -> String {
    let fallback = || format!("{}V", a.or(b).unwrap_or("a0"));
    match (a, b) {
        (None, None) => "a0".into(),
        (None, Some(b)) => {
            let Some((ib, fb)) = split(b) else {
                return fallback();
            };
            if ib == SMALLEST_INTEGER {
                return format!("{ib}{}", bytes(midpoint(b"", Some(fb.as_bytes()))));
            }
            if ib < b {
                return ib.to_string();
            }
            decrement(ib).unwrap_or_else(fallback)
        }
        (Some(a), None) => {
            let Some((ia, fa)) = split(a) else {
                return fallback();
            };
            increment(ia).unwrap_or_else(|| format!("{ia}{}", bytes(midpoint(fa.as_bytes(), None))))
        }
        (Some(a), Some(b)) => {
            let (Some((ia, fa)), Some((ib, fb))) = (split(a), split(b)) else {
                return fallback();
            };
            if ia == ib {
                return format!(
                    "{ia}{}",
                    bytes(midpoint(fa.as_bytes(), Some(fb.as_bytes())))
                );
            }
            match increment(ia) {
                Some(next) if next.as_str() < b => next,
                _ => format!("{ia}{}", bytes(midpoint(fa.as_bytes(), None))),
            }
        }
    }
}

fn bytes(key: Vec<u8>) -> String {
    String::from_utf8(key).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_reference_keys() {
        assert_eq!(between(None, None), "a0");
        assert_eq!(between(Some("a0"), None), "a1");
        assert_eq!(between(Some("a1"), None), "a2");
        assert_eq!(between(None, Some("a0")), "Zz");
        assert_eq!(between(Some("a0"), Some("a1")), "a0V");
        assert_eq!(between(Some("a1"), Some("a2")), "a1V");
        assert_eq!(between(Some("a0V"), Some("a1")), "a0l");
        assert_eq!(between(Some("Zz"), Some("a0")), "ZzV");
        assert_eq!(between(Some("az"), None), "b00");
        assert_eq!(between(Some("b00"), None), "b01");
    }

    #[test]
    fn keeps_order_under_repeated_inserts() {
        let mut keys = vec![between(None, None)];
        for i in 0..400 {
            let at = (i * 7) % (keys.len() + 1);
            let a = at.checked_sub(1).map(|j| keys[j].as_str());
            let b = keys.get(at).map(String::as_str);
            let key = between(a, b);
            if let Some(a) = a {
                assert!(a < key.as_str(), "{a} < {key}");
            }
            if let Some(b) = b {
                assert!(key.as_str() < b, "{key} < {b}");
            }
            keys.insert(at, key);
        }
        let mut sorted = keys.clone();
        sorted.sort();
        assert_eq!(keys, sorted);
    }
}
