//! CSS color parsing and WCAG contrast.
//!
//! Colors in a Delight library are `#rrggbb`, `#rrggbbaa` or
//! `oklch(L C H / A)` strings. Contrast follows WCAG 2.2: relative luminance
//! of gamma-decoded sRGB, ratio `(L1 + 0.05) / (L2 + 0.05)`. OKLCH colors
//! outside the sRGB gamut are clipped per channel, as browsers do.

/// A gamma-encoded sRGB color with each channel and alpha in `0..=1`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Srgb {
    pub red: f64,
    pub green: f64,
    pub blue: f64,
    pub alpha: f64,
}

impl Srgb {
    pub const WHITE: Srgb = Srgb {
        red: 1.0,
        green: 1.0,
        blue: 1.0,
        alpha: 1.0,
    };

    /// WCAG relative luminance, ignoring alpha.
    pub fn relative_luminance(self) -> f64 {
        0.2126 * decode(self.red) + 0.7152 * decode(self.green) + 0.0722 * decode(self.blue)
    }

    /// Whether the color has no transparency.
    pub fn is_opaque(self) -> bool {
        self.alpha >= 1.0
    }

    /// This color painted over an opaque `background`.
    pub fn over(self, background: Srgb) -> Srgb {
        let alpha = self.alpha;
        let mix = |top: f64, bottom: f64| top * alpha + bottom * (1.0 - alpha);
        Srgb {
            red: mix(self.red, background.red),
            green: mix(self.green, background.green),
            blue: mix(self.blue, background.blue),
            alpha: 1.0,
        }
    }
}

/// Parses `#rrggbb`, `#rrggbbaa` or `oklch(L C H)` with an optional
/// `/ A`. `L` and `A` may be percentages; `H` may end in `deg`.
pub fn parse_color(text: &str) -> Option<Srgb> {
    let text = text.trim();
    if let Some(hex) = text.strip_prefix('#') {
        return parse_hex(hex);
    }
    text.strip_prefix("oklch(")
        .and_then(|rest| rest.strip_suffix(')'))
        .and_then(parse_oklch)
}

/// The WCAG contrast ratio of `foreground` painted over an opaque
/// `background`, from 1 to 21.
pub fn contrast_ratio(foreground: Srgb, background: Srgb) -> f64 {
    let painted = foreground.over(background);
    let a = painted.relative_luminance();
    let b = background.relative_luminance();
    let (lighter, darker) = if a >= b { (a, b) } else { (b, a) };
    (lighter + 0.05) / (darker + 0.05)
}

fn parse_hex(hex: &str) -> Option<Srgb> {
    if !matches!(hex.len(), 6 | 8) || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |start: usize| {
        u8::from_str_radix(&hex[start..start + 2], 16)
            .ok()
            .map(|value| f64::from(value) / 255.0)
    };
    Some(Srgb {
        red: channel(0)?,
        green: channel(2)?,
        blue: channel(4)?,
        alpha: if hex.len() == 8 { channel(6)? } else { 1.0 },
    })
}

fn parse_oklch(inner: &str) -> Option<Srgb> {
    let (channels, alpha) = match inner.split_once('/') {
        Some((channels, alpha)) => (channels, Some(alpha.trim())),
        None => (inner, None),
    };
    let parts: Vec<&str> = channels.split_whitespace().collect();
    let [lightness, chroma, hue] = parts[..] else {
        return None;
    };
    let lightness = parse_number_or_percent(lightness, 1.0)?;
    let chroma = parse_number_or_percent(chroma, 0.4)?;
    let hue: f64 = hue.strip_suffix("deg").unwrap_or(hue).parse().ok()?;
    let alpha = match alpha {
        Some(alpha) => parse_number_or_percent(alpha, 1.0)?,
        None => 1.0,
    };
    if !(0.0..=1.0).contains(&lightness) || chroma < 0.0 || !(0.0..=1.0).contains(&alpha) {
        return None;
    }
    let (red, green, blue) = oklch_to_linear_srgb(lightness, chroma, hue);
    Some(Srgb {
        red: encode(red),
        green: encode(green),
        blue: encode(blue),
        alpha,
    })
}

/// A plain number, or a percentage of `full`.
fn parse_number_or_percent(text: &str, full: f64) -> Option<f64> {
    match text.strip_suffix('%') {
        Some(percent) => percent
            .parse::<f64>()
            .ok()
            .map(|value| value / 100.0 * full),
        None => text.parse().ok(),
    }
}

fn oklch_to_linear_srgb(lightness: f64, chroma: f64, hue: f64) -> (f64, f64, f64) {
    let radians = hue.to_radians();
    let a = chroma * radians.cos();
    let b = chroma * radians.sin();
    let l = (lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b).powi(3);
    let m = (lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b).powi(3);
    let s = (lightness - 0.089_484_177_5 * a - 1.291_485_548 * b).powi(3);
    (
        4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s,
        -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s,
        -0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701 * s,
    )
}

/// Linear light to gamma-encoded sRGB, clipped to the gamut.
fn encode(linear: f64) -> f64 {
    let value = linear.clamp(0.0, 1.0);
    if value <= 0.003_130_8 {
        12.92 * value
    } else {
        1.055 * value.powf(1.0 / 2.4) - 0.055
    }
}

/// Gamma-encoded sRGB to linear light.
fn decode(encoded: f64) -> f64 {
    if encoded <= 0.040_45 {
        encoded / 12.92
    } else {
        ((encoded + 0.055) / 1.055).powf(2.4)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64, tolerance: f64) -> bool {
        (a - b).abs() <= tolerance
    }

    #[test]
    fn black_on_white_is_21() {
        let black = parse_color("#000000").expect("black parses");
        assert!(close(contrast_ratio(black, Srgb::WHITE), 21.0, 1e-9));
    }

    #[test]
    fn known_gray_matches_wcag() {
        let gray = parse_color("#737373").expect("gray parses");
        assert!(close(contrast_ratio(gray, Srgb::WHITE), 4.74, 0.01));
    }

    #[test]
    fn oklch_extremes_are_white_and_black() {
        let white = parse_color("oklch(1 0 0)").expect("white parses");
        assert!(close(white.red, 1.0, 1e-6) && close(white.blue, 1.0, 1e-6));
        let black = parse_color("oklch(0% 0 0deg)").expect("black parses");
        assert!(close(black.relative_luminance(), 0.0, 1e-9));
    }

    #[test]
    fn oklch_red_lands_in_srgb() {
        // Tailwind's red-600, which renders as #e7000b.
        let red = parse_color("oklch(0.577 0.245 27.325)").expect("red parses");
        assert!(close(red.red * 255.0, 231.0, 1.0));
        assert!(close(red.green * 255.0, 0.0, 1.0));
        assert!(close(red.blue * 255.0, 11.0, 1.5));
    }

    #[test]
    fn reads_alpha() {
        let veil = parse_color("oklch(1 0 0 / 10%)").expect("alpha parses");
        assert!(close(veil.alpha, 0.1, 1e-9));
        assert!(!veil.is_opaque());
        let hex = parse_color("#0000001a").expect("hex alpha parses");
        assert!(close(hex.alpha, 26.0 / 255.0, 1e-9));
    }

    #[test]
    fn rejects_other_forms() {
        assert!(parse_color("red").is_none());
        assert!(parse_color("#fff").is_none());
        assert!(parse_color("oklch(1 0)").is_none());
        assert!(parse_color("rgb(0 0 0)").is_none());
    }
}
