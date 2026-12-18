//! CSS colors to DTCG 2025.10 color values.
//!
//! A DTCG color names its color space and gives its components in that
//! space, so a CSS color converts without changing its numbers: `#4f46e5`
//! becomes sRGB components, `oklch(0.97 0 0)` stays OKLCH. Only colors that
//! have no fixed value (`currentColor`, `var()`, `color-mix()`, most named
//! colors) are refused.

use serde_json::{Map, Value, json};

/// A parsed component: a number or the `none` keyword.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Part {
    Num(f64),
    None,
}

impl Part {
    fn json(self) -> Value {
        match self {
            Part::Num(n) => json!(round(n)),
            Part::None => json!("none"),
        }
    }
}

/// Rounds to 6 decimals, which is past what any color space resolves, so
/// the JSON stays readable.
fn round(n: f64) -> f64 {
    let r = (n * 1_000_000.0).round() / 1_000_000.0;
    if r == 0.0 { 0.0 } else { r }
}

fn number(token: &str) -> Option<f64> {
    token.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// A component that may be a percentage, where 100% equals `full`.
fn scaled(token: &str, full: f64) -> Result<Part, String> {
    if token.eq_ignore_ascii_case("none") {
        return Ok(Part::None);
    }
    if let Some(p) = token.strip_suffix('%') {
        return number(p)
            .map(|n| Part::Num(n / 100.0 * full))
            .ok_or_else(|| format!("{token} is not a number"));
    }
    number(token)
        .map(Part::Num)
        .ok_or_else(|| format!("{token} is not a number"))
}

/// A hue in degrees.
fn hue(token: &str) -> Result<Part, String> {
    if token.eq_ignore_ascii_case("none") {
        return Ok(Part::None);
    }
    let lower = token.to_ascii_lowercase();
    let (value, factor) = if let Some(v) = lower.strip_suffix("deg") {
        (v, 1.0)
    } else if let Some(v) = lower.strip_suffix("grad") {
        (v, 0.9)
    } else if let Some(v) = lower.strip_suffix("rad") {
        (v, 180.0 / std::f64::consts::PI)
    } else if let Some(v) = lower.strip_suffix("turn") {
        (v, 360.0)
    } else {
        (lower.as_str(), 1.0)
    };
    let n = number(value).ok_or_else(|| format!("{token} is not a hue"))?;
    Ok(Part::Num((n * factor).rem_euclid(360.0)))
}

fn alpha(token: Option<&str>) -> Result<Option<f64>, String> {
    let Some(token) = token else { return Ok(None) };
    match scaled(token, 1.0)? {
        Part::Num(n) => Ok(Some(n.clamp(0.0, 1.0))),
        Part::None => Ok(Some(0.0)),
    }
}

/// The components inside `name(...)` and the optional alpha, accepting both
/// the space-separated (`r g b / a`) and the legacy comma syntax.
fn arguments(inner: &str) -> (Vec<String>, Option<String>) {
    let (main, slash_alpha) = match inner.split_once('/') {
        Some((m, a)) => (m, Some(a.trim().to_owned())),
        None => (inner, None),
    };
    let commas = main.contains(',');
    let parts: Vec<String> = if commas {
        main.split(',').map(|p| p.trim().to_owned()).collect()
    } else {
        main.split_whitespace().map(str::to_owned).collect()
    };
    let parts: Vec<String> = parts.into_iter().filter(|p| !p.is_empty()).collect();
    // Only the comma syntax, such as `rgba(0, 0, 0, 0.25)`, puts the alpha
    // fourth; the space syntax always uses a slash.
    if commas && slash_alpha.is_none() && parts.len() == 4 {
        let mut parts = parts;
        let a = parts.pop();
        return (parts, a);
    }
    (parts, slash_alpha)
}

fn object(space: &str, components: [Part; 3], alpha: Option<f64>, hex: Option<String>) -> Value {
    let mut map = Map::new();
    map.insert("colorSpace".to_owned(), json!(space));
    map.insert(
        "components".to_owned(),
        Value::Array(components.iter().map(|c| c.json()).collect()),
    );
    if let Some(a) = alpha
        && a < 1.0
    {
        map.insert("alpha".to_owned(), json!(round(a)));
    }
    if let Some(hex) = hex {
        map.insert("hex".to_owned(), json!(hex));
    }
    Value::Object(map)
}

fn hex_color(digits: &str) -> Result<Value, String> {
    let expand: String = match digits.len() {
        3 | 4 => digits.chars().flat_map(|c| [c, c]).collect(),
        6 | 8 => digits.to_owned(),
        _ => return Err(format!("#{digits} is not a hex color")),
    };
    if !expand.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("#{digits} is not a hex color"));
    }
    let byte = |i: usize| u8::from_str_radix(&expand[i..i + 2], 16).unwrap_or(0);
    let rgb = [byte(0), byte(2), byte(4)];
    let a = (expand.len() == 8).then(|| f64::from(byte(6)) / 255.0);
    Ok(object(
        "srgb",
        rgb.map(|c| Part::Num(f64::from(c) / 255.0)),
        a,
        Some(format!("#{}", expand[..6].to_ascii_lowercase())),
    ))
}

fn three(parts: &[String], what: &str) -> Result<[String; 3], String> {
    if parts.len() != 3 {
        return Err(format!("{what} needs three components"));
    }
    Ok([parts[0].clone(), parts[1].clone(), parts[2].clone()])
}

/// The DTCG name of a CSS `color()` space.
fn predefined_space(name: &str) -> Option<&'static str> {
    Some(match name {
        "srgb" => "srgb",
        "srgb-linear" => "srgb-linear",
        "display-p3" => "display-p3",
        "a98-rgb" => "a98-rgb",
        "prophoto-rgb" => "prophoto-rgb",
        "rec2020" => "rec2020",
        "xyz" | "xyz-d65" => "xyz-d65",
        "xyz-d50" => "xyz-d50",
        _ => return None,
    })
}

/// Converts a CSS color to a DTCG color value, or says why it cannot.
pub fn dtcg_color(css: &str) -> Result<Value, String> {
    let text = css.trim();
    let lower = text.to_ascii_lowercase();
    if let Some(digits) = lower.strip_prefix('#') {
        return hex_color(digits);
    }
    match lower.as_str() {
        "transparent" => {
            return Ok(object(
                "srgb",
                [Part::Num(0.0); 3],
                Some(0.0),
                Some("#000000".to_owned()),
            ));
        }
        "black" => return hex_color("000000"),
        "white" => return hex_color("ffffff"),
        _ => {}
    }
    let Some((name, rest)) = lower.split_once('(') else {
        return Err(format!(
            "{text} is a CSS keyword with no fixed color value in DTCG"
        ));
    };
    let Some(inner) = rest.trim_end().strip_suffix(')') else {
        return Err(format!("{text} is not a complete color"));
    };
    if inner.contains('(') {
        return Err(format!(
            "{text} is computed by the browser (it nests a function), so it has no fixed DTCG value"
        ));
    }
    let name = name.trim();
    let (parts, a) = arguments(inner);
    let a = alpha(a.as_deref())?;
    match name {
        "rgb" | "rgba" => {
            let [r, g, b] = three(&parts, "rgb()")?;
            let comps =
                [scaled(&r, 255.0)?, scaled(&g, 255.0)?, scaled(&b, 255.0)?].map(|p| match p {
                    Part::Num(n) => Part::Num(n / 255.0),
                    none => none,
                });
            Ok(object("srgb", comps, a, None))
        }
        "hsl" | "hsla" | "hwb" => {
            let [h, x, y] = three(&parts, "hsl()")?;
            let space = if name == "hwb" { "hwb" } else { "hsl" };
            Ok(object(
                space,
                [hue(&h)?, scaled(&x, 100.0)?, scaled(&y, 100.0)?],
                a,
                None,
            ))
        }
        "oklch" => {
            let [l, c, h] = three(&parts, "oklch()")?;
            Ok(object(
                "oklch",
                [scaled(&l, 1.0)?, scaled(&c, 0.4)?, hue(&h)?],
                a,
                None,
            ))
        }
        "oklab" => {
            let [l, x, y] = three(&parts, "oklab()")?;
            Ok(object(
                "oklab",
                [scaled(&l, 1.0)?, scaled(&x, 0.4)?, scaled(&y, 0.4)?],
                a,
                None,
            ))
        }
        "lab" => {
            let [l, x, y] = three(&parts, "lab()")?;
            Ok(object(
                "lab",
                [scaled(&l, 100.0)?, scaled(&x, 125.0)?, scaled(&y, 125.0)?],
                a,
                None,
            ))
        }
        "lch" => {
            let [l, c, h] = three(&parts, "lch()")?;
            Ok(object(
                "lch",
                [scaled(&l, 100.0)?, scaled(&c, 150.0)?, hue(&h)?],
                a,
                None,
            ))
        }
        "color" => {
            let Some((space, comps)) = parts.split_first() else {
                return Err(format!("{text} names no color space"));
            };
            let Some(space) = predefined_space(space) else {
                return Err(format!("{text} uses a color space DTCG does not have"));
            };
            let [x, y, z] = three(comps, "color()")?;
            Ok(object(
                space,
                [scaled(&x, 1.0)?, scaled(&y, 1.0)?, scaled(&z, 1.0)?],
                a,
                None,
            ))
        }
        _ => Err(format!("{text} is not a color DTCG can express")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_and_keywords() {
        assert_eq!(
            dtcg_color("#4F46E5").unwrap(),
            json!({"colorSpace": "srgb", "components": [0.309804, 0.27451, 0.898039], "hex": "#4f46e5"})
        );
        assert_eq!(
            dtcg_color("#0000000d").unwrap(),
            json!({"colorSpace": "srgb", "components": [0.0, 0.0, 0.0], "alpha": 0.05098, "hex": "#000000"})
        );
        assert_eq!(dtcg_color("#fff").unwrap()["hex"], json!("#ffffff"));
        assert_eq!(dtcg_color("transparent").unwrap()["alpha"], json!(0.0));
        assert!(dtcg_color("currentColor").is_err());
        assert!(dtcg_color("rebeccapurple").is_err());
        assert!(dtcg_color("var(--x)").is_err());
        assert!(dtcg_color("color-mix(in oklch, red, blue)").is_err());
    }

    #[test]
    fn functions_keep_their_space() {
        assert_eq!(
            dtcg_color("oklch(0.97 0 0)").unwrap(),
            json!({"colorSpace": "oklch", "components": [0.97, 0.0, 0.0]})
        );
        assert_eq!(
            dtcg_color("oklch(1 0 0 / 10%)").unwrap(),
            json!({"colorSpace": "oklch", "components": [1.0, 0.0, 0.0], "alpha": 0.1})
        );
        assert_eq!(
            dtcg_color("oklch(70.4% 0.191 22.216deg)").unwrap()["components"],
            json!([0.704, 0.191, 22.216])
        );
        assert_eq!(
            dtcg_color("rgb(255 0 0 / 0.5)").unwrap(),
            json!({"colorSpace": "srgb", "components": [1.0, 0.0, 0.0], "alpha": 0.5})
        );
        assert_eq!(
            dtcg_color("rgba(0, 0, 0, 0.25)").unwrap()["alpha"],
            json!(0.25)
        );
        assert_eq!(
            dtcg_color("hsl(240 50% 25%)").unwrap()["components"],
            json!([240.0, 50.0, 25.0])
        );
        assert_eq!(
            dtcg_color("color(display-p3 1 0.5 none)").unwrap(),
            json!({"colorSpace": "display-p3", "components": [1.0, 0.5, "none"]})
        );
        assert_eq!(
            dtcg_color("lch(50% 75 0.5turn)").unwrap()["components"],
            json!([50.0, 75.0, 180.0])
        );
    }
}
