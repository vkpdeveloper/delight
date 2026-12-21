//! Names and paths: identifiers, file slugs and number formatting.

/// Splits a display name into words on case changes and anything that is
/// not a letter or digit.
fn words(name: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut prev: Option<char> = None;
    for ch in name.chars() {
        if !ch.is_ascii_alphanumeric() {
            if !current.is_empty() {
                out.push(std::mem::take(&mut current));
            }
            prev = None;
            continue;
        }
        let boundary = match prev {
            Some(p) => {
                (p.is_ascii_lowercase() && ch.is_ascii_uppercase())
                    || (p.is_ascii_digit() && ch.is_ascii_alphabetic())
            }
            None => false,
        };
        if boundary && !current.is_empty() {
            out.push(std::mem::take(&mut current));
        }
        current.push(ch);
        prev = Some(ch);
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// `Billing settings` becomes `BillingSettings`. Falls back to `fallback`
/// when nothing usable is left, and never starts with a digit.
pub fn pascal_case(name: &str, fallback: &str) -> String {
    let mut out = String::new();
    for word in words(name) {
        let mut chars = word.chars();
        if let Some(first) = chars.next() {
            out.push(first.to_ascii_uppercase());
            out.extend(chars);
        }
    }
    if out.is_empty() {
        return fallback.to_owned();
    }
    if out.starts_with(|c: char| c.is_ascii_digit()) {
        out.insert_str(0, fallback);
    }
    out
}

/// `Upgrade button` becomes `upgradeButton`, for local identifiers. Falls
/// back like [`pascal_case`], so it always starts with a lowercase letter.
pub fn camel_case(name: &str, fallback: &str) -> String {
    let pascal = pascal_case(name, fallback);
    let mut chars = pascal.chars();
    match chars.next() {
        Some(first) => first.to_ascii_lowercase().to_string() + chars.as_str(),
        None => pascal,
    }
}

/// `CardHeader` becomes `card-header`.
pub fn kebab_case(name: &str) -> String {
    words(name)
        .into_iter()
        .map(|w| w.to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join("-")
}

/// A custom property name without its leading dashes: `--primary` becomes
/// `primary`.
pub fn css_var_name(css_name: &str) -> String {
    let trimmed = css_name.trim().trim_start_matches('-');
    let clean: String = trimmed
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if clean.is_empty() {
        "token".to_owned()
    } else {
        clean
    }
}

/// Whether `name` can be used as a JSX component name.
pub fn is_component_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_uppercase())
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Formats a number without trailing zeros: `16`, `1.5`, `0.125`.
pub fn fmt_num(value: f64) -> String {
    if value == 0.0 || !value.is_finite() {
        return "0".to_owned();
    }
    if value.fract() == 0.0 && value.abs() < 1e15 {
        return format!("{}", value as i64);
    }
    let text = format!("{value:.4}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    if text == "-0" || text.is_empty() {
        "0".to_owned()
    } else {
        text.to_owned()
    }
}

/// Lowercase hex SHA-256 of some bytes.
pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest.iter() {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cases() {
        assert_eq!(
            pascal_case("Billing settings", "Artboard"),
            "BillingSettings"
        );
        assert_eq!(pascal_case("billing", "Artboard"), "Billing");
        assert_eq!(pascal_case("3 columns", "Artboard"), "Artboard3Columns");
        assert_eq!(pascal_case("  ", "Artboard"), "Artboard");
        assert_eq!(camel_case("Upgrade button", "Layer"), "upgradeButton");
        assert_eq!(camel_case("3 dots", "Layer"), "layer3Dots");
        assert_eq!(camel_case("", "Layer"), "layer");
        assert_eq!(kebab_case("CardHeader"), "card-header");
        assert_eq!(kebab_case("Payment method"), "payment-method");
        assert_eq!(css_var_name("--primary"), "primary");
        assert!(is_component_name("CardTitle"));
        assert!(!is_component_name("card"));
    }

    #[test]
    fn numbers() {
        assert_eq!(fmt_num(16.0), "16");
        assert_eq!(fmt_num(1.5), "1.5");
        assert_eq!(fmt_num(0.125), "0.125");
        assert_eq!(fmt_num(-0.0), "0");
        assert_eq!(fmt_num(4.25), "4.25");
    }

    #[test]
    fn hashes() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
