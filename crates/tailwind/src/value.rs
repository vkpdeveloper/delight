//! Small helpers for numbers, lengths and colors shared by both directions
//! of the mapping.

use delight_protocol::{ColorValue, NumberValue, PropValue, Unit};

/// Pixels per `rem`. Delight renders at the browser default.
pub const ROOT_FONT_PX: f64 = 16.0;

/// Whether two numbers are equal, ignoring floating point noise.
pub fn near(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-6
}

/// A length in pixels, for `px` and `rem` values.
pub fn to_px(number: &NumberValue) -> Option<f64> {
    match number.unit {
        Unit::Px => Some(number.value),
        Unit::Rem => Some(number.value * ROOT_FONT_PX),
        _ => None,
    }
}

pub fn number(value: f64, unit: Unit) -> PropValue {
    PropValue::Number(NumberValue { value, unit })
}

pub fn px(value: f64) -> PropValue {
    number(value, Unit::Px)
}

pub fn plain(value: f64) -> PropValue {
    number(value, Unit::None)
}

pub fn color(value: impl Into<String>) -> PropValue {
    PropValue::Color(ColorValue {
        value: value.into(),
    })
}

/// Prints a number as both languages do: whole numbers without a fraction,
/// others in their shortest form.
pub fn fmt_num(value: f64) -> String {
    if value == value.trunc() && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

/// The CSS suffix of a unit.
pub fn unit_suffix(unit: Unit) -> &'static str {
    match unit {
        Unit::None => "",
        Unit::Px => "px",
        Unit::Rem => "rem",
        Unit::Em => "em",
        Unit::Percent => "%",
        Unit::Deg => "deg",
        Unit::Ms => "ms",
    }
}

/// A number as CSS writes it, such as `18px` or `1.5`.
pub fn fmt_length(number: &NumberValue) -> String {
    format!("{}{}", fmt_num(number.value), unit_suffix(number.unit))
}

/// Parses a plain decimal number: digits with an optional fraction and an
/// optional leading minus sign.
pub fn parse_number(text: &str) -> Option<f64> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let (whole, fraction) = match digits.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (digits, None),
    };
    let all_digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let valid = match fraction {
        None => !whole.is_empty() && all_digits(whole),
        Some(fraction) => !fraction.is_empty() && all_digits(whole) && all_digits(fraction),
    };
    if valid { text.parse().ok() } else { None }
}

/// Parses a CSS number with an optional unit, such as `18px`, `1.5rem`,
/// `37%`, `45deg` or `1.4`.
pub fn parse_length(text: &str) -> Option<NumberValue> {
    const UNITS: [(&str, Unit); 6] = [
        ("px", Unit::Px),
        ("rem", Unit::Rem),
        ("em", Unit::Em),
        ("%", Unit::Percent),
        ("deg", Unit::Deg),
        ("ms", Unit::Ms),
    ];
    for (suffix, unit) in UNITS {
        if let Some(value) = text.strip_suffix(suffix).and_then(parse_number) {
            return Some(NumberValue { value, unit });
        }
    }
    parse_number(text).map(|value| NumberValue {
        value,
        unit: Unit::None,
    })
}

fn is_hex(text: &str) -> bool {
    text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Parses a color literal Delight stores (`#rgb`, `#rgba`, `#rrggbb`,
/// `#rrggbbaa` or `oklch(...)`) into its normal form: lowercase hex with six
/// or eight digits, or `oklch(L C H)` / `oklch(L C H / A)` with single
/// spaces.
pub fn parse_color(text: &str) -> Option<String> {
    let text = text.trim();
    if let Some(hex) = text.strip_prefix('#') {
        if !is_hex(hex) {
            return None;
        }
        let hex = hex.to_ascii_lowercase();
        return match hex.len() {
            3 | 4 => Some(format!(
                "#{}",
                hex.chars().flat_map(|c| [c, c]).collect::<String>()
            )),
            6 | 8 => Some(format!("#{hex}")),
            _ => None,
        };
    }
    let lower = text.to_ascii_lowercase();
    let args = lower.strip_prefix("oklch(")?.strip_suffix(')')?;
    let args = args.replace('/', " / ");
    let parts: Vec<&str> = args.split_whitespace().collect();
    let valid = match parts.as_slice() {
        [l, c, h] => [l, c, h].iter().all(|p| parse_length(p).is_some()),
        [l, c, h, "/", a] => [l, c, h, a].iter().all(|p| parse_length(p).is_some()),
        _ => false,
    };
    valid.then(|| format!("oklch({})", parts.join(" ")))
}

/// The normal form of a stored color, or the color lowercased when it is
/// not one Delight understands.
pub fn normalize_color(text: &str) -> String {
    parse_color(text).unwrap_or_else(|| text.trim().to_ascii_lowercase())
}

/// Applies an opacity (0 to 1) to a normalized color.
pub fn with_alpha(color: &str, alpha: f64) -> String {
    if near(alpha, 1.0) {
        return color.to_owned();
    }
    if let Some(hex) = color.strip_prefix('#') {
        let (rgb, existing) = match hex.len() {
            8 => (&hex[..6], u8::from_str_radix(&hex[6..], 16).unwrap_or(255)),
            _ => (hex, 255),
        };
        let channel = (f64::from(existing) * alpha).round() as u8;
        return format!("#{rgb}{channel:02x}");
    }
    if let Some(args) = color
        .strip_prefix("oklch(")
        .and_then(|a| a.strip_suffix(')'))
    {
        return match args.split_once(" / ") {
            Some((lch, existing)) => {
                let existing = parse_length(existing).map_or(1.0, |n| match n.unit {
                    Unit::Percent => n.value / 100.0,
                    _ => n.value,
                });
                format!("oklch({lch} / {})", fmt_num(existing * alpha))
            }
            None => format!("oklch({args} / {})", fmt_num(alpha)),
        };
    }
    color.to_owned()
}

/// Turns spaces into underscores for an arbitrary value in a class name.
pub fn to_class_text(text: &str) -> String {
    text.replace(' ', "_")
}
