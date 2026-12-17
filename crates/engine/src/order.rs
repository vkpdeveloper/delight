//! Fractional order keys.
//!
//! Siblings sort by their `order` key compared as byte strings. Keys follow
//! the `fractional-indexing` scheme in base 62: an integer part whose first
//! character gives its length (`a0`, `a1`, … `az`, `b10`, …) and an optional
//! fractional part that never ends in `0`. A key can always be found between
//! two others, so inserting or moving never renumbers siblings, and appending
//! one at a time grows keys only very slowly.

const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SMALLEST_INTEGER: &str = "A00000000000000000000000000";

/// Why no key could be produced.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OrderKeyError(pub String);

impl std::fmt::Display for OrderKeyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for OrderKeyError {}

fn err(message: impl Into<String>) -> OrderKeyError {
    OrderKeyError(message.into())
}

fn digit_index(byte: u8) -> Result<usize, OrderKeyError> {
    DIGITS
        .iter()
        .position(|digit| *digit == byte)
        .ok_or_else(|| err(format!("`{}` is not a base 62 digit", byte as char)))
}

fn digit(index: usize) -> char {
    DIGITS[index] as char
}

/// A key strictly between two fractional parts (`b` absent means no upper
/// bound).
fn midpoint(a: &str, b: Option<&str>) -> Result<String, OrderKeyError> {
    if let Some(b) = b {
        if a >= b {
            return Err(err(format!("`{a}` is not below `{b}`")));
        }
    }
    if a.ends_with('0') || b.is_some_and(|b| b.ends_with('0')) {
        return Err(err("fractional parts must not end in 0"));
    }
    if let Some(b) = b {
        let a_bytes = a.as_bytes();
        let b_bytes = b.as_bytes();
        let mut n = 0;
        while n < b_bytes.len() && a_bytes.get(n).copied().unwrap_or(b'0') == b_bytes[n] {
            n += 1;
        }
        if n > 0 {
            let rest_a = if n < a.len() { &a[n..] } else { "" };
            return Ok(format!("{}{}", &b[..n], midpoint(rest_a, Some(&b[n..]))?));
        }
    }
    let digit_a = match a.as_bytes().first() {
        Some(byte) => digit_index(*byte)?,
        None => 0,
    };
    let digit_b = match b {
        Some(b) => digit_index(
            *b.as_bytes()
                .first()
                .ok_or_else(|| err("empty upper bound"))?,
        )?,
        None => DIGITS.len(),
    };
    if digit_b > digit_a + 1 {
        Ok(digit((digit_a + digit_b).div_ceil(2)).to_string())
    } else if let Some(b) = b.filter(|b| b.len() > 1) {
        Ok(b[..1].to_string())
    } else {
        let rest = if a.is_empty() { "" } else { &a[1..] };
        Ok(format!("{}{}", digit(digit_a), midpoint(rest, None)?))
    }
}

fn integer_length(head: u8) -> Result<usize, OrderKeyError> {
    match head {
        b'a'..=b'z' => Ok(usize::from(head - b'a') + 2),
        b'A'..=b'Z' => Ok(usize::from(b'Z' - head) + 2),
        _ => Err(err(format!("`{}` cannot start an order key", head as char))),
    }
}

fn integer_part(key: &str) -> Result<&str, OrderKeyError> {
    let head = *key
        .as_bytes()
        .first()
        .ok_or_else(|| err("empty order key"))?;
    let length = integer_length(head)?;
    if length > key.len() {
        return Err(err(format!("`{key}` is too short for its integer part")));
    }
    Ok(&key[..length])
}

/// Checks that `key` is a well-formed order key.
pub fn validate(key: &str) -> Result<(), OrderKeyError> {
    if key == SMALLEST_INTEGER {
        return Err(err("the smallest integer cannot be a key"));
    }
    for byte in key.bytes() {
        digit_index(byte)?;
    }
    let integer = integer_part(key)?;
    if key[integer.len()..].ends_with('0') {
        return Err(err(format!("`{key}` ends in 0")));
    }
    Ok(())
}

fn increment_integer(x: &str) -> Result<Option<String>, OrderKeyError> {
    let bytes = x.as_bytes();
    let head = bytes[0];
    let mut digits: Vec<u8> = bytes[1..].to_vec();
    let mut carry = true;
    let mut i = digits.len();
    while carry && i > 0 {
        i -= 1;
        let next = digit_index(digits[i])? + 1;
        if next == DIGITS.len() {
            digits[i] = DIGITS[0];
        } else {
            digits[i] = DIGITS[next];
            carry = false;
        }
    }
    if carry {
        if head == b'Z' {
            return Ok(Some("a0".to_owned()));
        }
        if head == b'z' {
            return Ok(None);
        }
        let new_head = head + 1;
        if new_head > b'a' {
            digits.push(DIGITS[0]);
        } else {
            digits.pop();
        }
        let mut out = String::with_capacity(digits.len() + 1);
        out.push(new_head as char);
        out.extend(digits.iter().map(|d| *d as char));
        return Ok(Some(out));
    }
    let mut out = String::with_capacity(digits.len() + 1);
    out.push(head as char);
    out.extend(digits.iter().map(|d| *d as char));
    Ok(Some(out))
}

fn decrement_integer(x: &str) -> Result<Option<String>, OrderKeyError> {
    let bytes = x.as_bytes();
    let head = bytes[0];
    let mut digits: Vec<u8> = bytes[1..].to_vec();
    let mut borrow = true;
    let mut i = digits.len();
    while borrow && i > 0 {
        i -= 1;
        let index = digit_index(digits[i])?;
        if index == 0 {
            digits[i] = DIGITS[DIGITS.len() - 1];
        } else {
            digits[i] = DIGITS[index - 1];
            borrow = false;
        }
    }
    if borrow {
        if head == b'a' {
            return Ok(Some("Zz".to_owned()));
        }
        if head == b'A' {
            return Ok(None);
        }
        let new_head = head - 1;
        if new_head < b'Z' {
            digits.push(DIGITS[DIGITS.len() - 1]);
        } else {
            digits.pop();
        }
        let mut out = String::with_capacity(digits.len() + 1);
        out.push(new_head as char);
        out.extend(digits.iter().map(|d| *d as char));
        return Ok(Some(out));
    }
    let mut out = String::with_capacity(digits.len() + 1);
    out.push(head as char);
    out.extend(digits.iter().map(|d| *d as char));
    Ok(Some(out))
}

/// A key strictly between `a` and `b`. `None` means no bound on that side.
pub fn key_between(a: Option<&str>, b: Option<&str>) -> Result<String, OrderKeyError> {
    if let Some(a) = a {
        validate(a)?;
    }
    if let Some(b) = b {
        validate(b)?;
    }
    if let (Some(a), Some(b)) = (a, b) {
        if a >= b {
            return Err(err(format!("`{a}` is not below `{b}`")));
        }
    }
    match (a, b) {
        (None, None) => Ok("a0".to_owned()),
        (None, Some(b)) => {
            let integer = integer_part(b)?;
            let fraction = &b[integer.len()..];
            if integer == SMALLEST_INTEGER {
                return Ok(format!("{integer}{}", midpoint("", Some(fraction))?));
            }
            if integer < b {
                return Ok(integer.to_owned());
            }
            decrement_integer(integer)?.ok_or_else(|| err("no key fits before the smallest key"))
        }
        (Some(a), None) => {
            let integer = integer_part(a)?;
            let fraction = &a[integer.len()..];
            match increment_integer(integer)? {
                Some(next) => Ok(next),
                None => Ok(format!("{integer}{}", midpoint(fraction, None)?)),
            }
        }
        (Some(a), Some(b)) => {
            let integer_a = integer_part(a)?;
            let fraction_a = &a[integer_a.len()..];
            let integer_b = integer_part(b)?;
            let fraction_b = &b[integer_b.len()..];
            if integer_a == integer_b {
                return Ok(format!(
                    "{integer_a}{}",
                    midpoint(fraction_a, Some(fraction_b))?
                ));
            }
            let next = increment_integer(integer_a)?
                .ok_or_else(|| err("no key fits after the largest key"))?;
            if next.as_str() < b {
                Ok(next)
            } else {
                Ok(format!("{integer_a}{}", midpoint(fraction_a, None)?))
            }
        }
    }
}

/// `n` ascending keys strictly between `a` and `b`.
pub fn keys_between(
    a: Option<&str>,
    b: Option<&str>,
    n: usize,
) -> Result<Vec<String>, OrderKeyError> {
    match n {
        0 => return Ok(Vec::new()),
        1 => return Ok(vec![key_between(a, b)?]),
        _ => {}
    }
    if b.is_none() {
        let mut keys = Vec::with_capacity(n);
        let mut current = key_between(a, None)?;
        keys.push(current.clone());
        for _ in 1..n {
            current = key_between(Some(&current), None)?;
            keys.push(current.clone());
        }
        return Ok(keys);
    }
    if a.is_none() {
        let mut keys = Vec::with_capacity(n);
        let mut current = key_between(None, b)?;
        keys.push(current.clone());
        for _ in 1..n {
            current = key_between(None, Some(&current))?;
            keys.push(current.clone());
        }
        keys.reverse();
        return Ok(keys);
    }
    let middle = n / 2;
    let pivot = key_between(a, b)?;
    let mut keys = keys_between(a, Some(&pivot), middle)?;
    keys.push(pivot.clone());
    keys.extend(keys_between(Some(&pivot), b, n - middle - 1)?);
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_reference_sequence() {
        assert_eq!(key_between(None, None).unwrap(), "a0");
        assert_eq!(key_between(Some("a0"), None).unwrap(), "a1");
        assert_eq!(key_between(Some("a1"), None).unwrap(), "a2");
        assert_eq!(key_between(None, Some("a0")).unwrap(), "Zz");
        assert_eq!(key_between(Some("a0"), Some("a1")).unwrap(), "a0V");
        assert_eq!(key_between(Some("a1"), Some("a2")).unwrap(), "a1V");
        assert_eq!(key_between(Some("az"), None).unwrap(), "b00");
        assert_eq!(key_between(Some("Zz"), None).unwrap(), "a0");
        assert_eq!(key_between(Some("a0V"), Some("a1")).unwrap(), "a0l");
    }

    #[test]
    fn keys_stay_ordered_and_short() {
        let mut last = key_between(None, None).unwrap();
        for _ in 0..1000 {
            let next = key_between(Some(&last), None).unwrap();
            assert!(next > last);
            last = next;
        }
        assert!(last.len() <= 4, "{last}");

        let keys = keys_between(Some("a0"), Some("a1"), 50).unwrap();
        assert_eq!(keys.len(), 50);
        assert!(keys.windows(2).all(|pair| pair[0] < pair[1]));
        assert!(keys.first().unwrap().as_str() > "a0");
        assert!(keys.last().unwrap().as_str() < "a1");

        let before = keys_between(None, Some("a0"), 5).unwrap();
        assert!(before.windows(2).all(|pair| pair[0] < pair[1]));
        assert!(before.last().unwrap().as_str() < "a0");
    }

    #[test]
    fn rejects_bad_bounds() {
        assert!(key_between(Some("a1"), Some("a0")).is_err());
        assert!(key_between(Some("a1"), Some("a1")).is_err());
        assert!(validate("a10").is_err());
        assert!(validate("a!").is_err());
        assert!(validate("").is_err());
    }
}
