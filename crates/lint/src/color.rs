//! Colors: parsing CSS colors and comparing them in OKLCH.
//!
//! Lint only needs to answer "is this the same color" and "is this roughly
//! the same hue", so every color is converted to OKLCH, where lightness,
//! chroma and hue line up with how people see color.

/// A color in OKLCH: lightness 0 to 1, chroma from 0, hue in degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Oklch {
    pub l: f64,
    pub c: f64,
    pub h: f64,
}

/// Chroma below this reads as gray (Tailwind's slate and gray stay below it),
/// so its hue means nothing.
pub const ACHROMATIC_CHROMA: f64 = 0.05;

impl Oklch {
    pub fn new(l: f64, c: f64, h: f64) -> Self {
        Self {
            l,
            c,
            h: h.rem_euclid(360.0),
        }
    }

    /// Whether the color is a gray, white or black.
    pub fn is_achromatic(&self) -> bool {
        self.c < ACHROMATIC_CHROMA
    }

    /// The shortest distance between two hues, in degrees (0 to 180).
    pub fn hue_distance(&self, other: &Oklch) -> f64 {
        let d = (self.h - other.h).abs().rem_euclid(360.0);
        if d > 180.0 { 360.0 - d } else { d }
    }

    /// Euclidean distance in OKLab. Below about 0.02 two colors look the
    /// same.
    pub fn distance(&self, other: &Oklch) -> f64 {
        let (l1, a1, b1) = self.lab();
        let (l2, a2, b2) = other.lab();
        ((l1 - l2).powi(2) + (a1 - a2).powi(2) + (b1 - b2).powi(2)).sqrt()
    }

    /// Whether two colors are the same for lint purposes.
    pub fn same_as(&self, other: &Oklch) -> bool {
        self.distance(other) < 0.02
    }

    /// Whether `other` belongs to the same color family: both grays of a
    /// similar lightness, or both colorful with hues within `max_hue`
    /// degrees.
    pub fn same_family(&self, other: &Oklch, max_hue: f64) -> bool {
        match (self.is_achromatic(), other.is_achromatic()) {
            (true, true) => (self.l - other.l).abs() < 0.25,
            (false, false) => self.hue_distance(other) <= max_hue,
            _ => false,
        }
    }

    fn lab(&self) -> (f64, f64, f64) {
        let radians = self.h.to_radians();
        (self.l, self.c * radians.cos(), self.c * radians.sin())
    }
}

/// Parses `#rgb`, `#rrggbb`, `#rrggbbaa` and `oklch(L C H / A)`. Also
/// accepts `rgb(r g b)` and `rgb(r, g, b)` so arbitrary Tailwind colors are
/// understood. Alpha is ignored.
pub fn parse_color(value: &str) -> Option<Oklch> {
    let value = value.trim();
    if let Some(hex) = value.strip_prefix('#') {
        return parse_hex(hex);
    }
    let lower = value.to_ascii_lowercase();
    if let Some(body) = function_body(&lower, "oklch") {
        return parse_oklch(body);
    }
    if let Some(body) = function_body(&lower, "rgb").or_else(|| function_body(&lower, "rgba")) {
        return parse_rgb(body);
    }
    None
}

fn function_body<'v>(value: &'v str, name: &str) -> Option<&'v str> {
    value
        .strip_prefix(name)?
        .trim_start()
        .strip_prefix('(')?
        .strip_suffix(')')
}

fn components(body: &str) -> Vec<&str> {
    body.split(|c: char| c == ',' || c == '/' || c.is_whitespace())
        .filter(|part| !part.is_empty())
        .collect()
}

fn parse_hex(hex: &str) -> Option<Oklch> {
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |s: &str| u8::from_str_radix(s, 16).ok().map(f64::from);
    let (r, g, b) = match hex.len() {
        3 | 4 => {
            let expand = |i: usize| channel(&hex[i..=i].repeat(2));
            (expand(0)?, expand(1)?, expand(2)?)
        }
        6 | 8 => (
            channel(&hex[0..2])?,
            channel(&hex[2..4])?,
            channel(&hex[4..6])?,
        ),
        _ => return None,
    };
    Some(srgb_to_oklch(r / 255.0, g / 255.0, b / 255.0))
}

fn parse_oklch(body: &str) -> Option<Oklch> {
    let parts = components(body);
    if parts.len() < 3 {
        return None;
    }
    let l = match parts[0].strip_suffix('%') {
        Some(percent) => percent.parse::<f64>().ok()? / 100.0,
        None => parts[0].parse::<f64>().ok()?,
    };
    let c = parts[1].parse::<f64>().ok()?;
    let h = parts[2]
        .trim_end_matches("deg")
        .parse::<f64>()
        .unwrap_or(0.0);
    Some(Oklch::new(l, c, h))
}

fn parse_rgb(body: &str) -> Option<Oklch> {
    let parts = components(body);
    if parts.len() < 3 {
        return None;
    }
    let channel = |s: &str| -> Option<f64> {
        match s.strip_suffix('%') {
            Some(percent) => percent.parse::<f64>().ok().map(|p| p / 100.0),
            None => s.parse::<f64>().ok().map(|v| v / 255.0),
        }
    };
    Some(srgb_to_oklch(
        channel(parts[0])?,
        channel(parts[1])?,
        channel(parts[2])?,
    ))
}

fn linear(channel: f64) -> f64 {
    if channel <= 0.04045 {
        channel / 12.92
    } else {
        ((channel + 0.055) / 1.055).powf(2.4)
    }
}

/// Converts sRGB channels in 0 to 1 to OKLCH.
pub fn srgb_to_oklch(r: f64, g: f64, b: f64) -> Oklch {
    let (r, g, b) = (linear(r), linear(g), linear(b));
    let l = (0.412_221_470_8 * r + 0.536_332_536_3 * g + 0.051_445_992_9 * b).cbrt();
    let m = (0.211_903_498_2 * r + 0.680_699_545_1 * g + 0.107_396_956_6 * b).cbrt();
    let s = (0.088_302_461_9 * r + 0.281_718_837_6 * g + 0.629_978_700_5 * b).cbrt();
    let lightness = 0.210_454_255_3 * l + 0.793_617_785_0 * m - 0.004_072_046_8 * s;
    let a = 1.977_998_495_1 * l - 2.428_592_205_0 * m + 0.450_593_709_9 * s;
    let bb = 0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766_0 * s;
    let chroma = (a * a + bb * bb).sqrt();
    let hue = if chroma < 1e-6 {
        0.0
    } else {
        bb.atan2(a).to_degrees()
    };
    Oklch::new(lightness, chroma, hue)
}

/// Tailwind's default palette families with their approximate hue and peak
/// chroma. Used to judge which tokens and variants a palette class is close
/// to; never written back into a design.
const PALETTE_FAMILIES: &[(&str, f64, f64)] = &[
    ("slate", 257.0, 0.045),
    ("gray", 264.0, 0.035),
    ("zinc", 286.0, 0.02),
    ("neutral", 0.0, 0.0),
    ("stone", 56.0, 0.015),
    ("red", 25.0, 0.24),
    ("orange", 47.0, 0.2),
    ("amber", 70.0, 0.18),
    ("yellow", 86.0, 0.18),
    ("lime", 131.0, 0.2),
    ("green", 150.0, 0.2),
    ("emerald", 163.0, 0.17),
    ("teal", 182.0, 0.14),
    ("cyan", 215.0, 0.14),
    ("sky", 237.0, 0.16),
    ("blue", 262.0, 0.24),
    ("indigo", 277.0, 0.25),
    ("violet", 293.0, 0.25),
    ("purple", 304.0, 0.26),
    ("fuchsia", 322.0, 0.28),
    ("pink", 354.0, 0.22),
    ("rose", 16.0, 0.24),
];

/// Shade, lightness and share of the family's peak chroma.
const PALETTE_SHADES: &[(&str, f64, f64)] = &[
    ("50", 0.97, 0.1),
    ("100", 0.94, 0.2),
    ("200", 0.89, 0.4),
    ("300", 0.81, 0.65),
    ("400", 0.71, 0.85),
    ("500", 0.63, 1.0),
    ("600", 0.55, 1.0),
    ("700", 0.48, 0.9),
    ("800", 0.42, 0.75),
    ("900", 0.38, 0.6),
    ("950", 0.27, 0.45),
];

/// Whether `family` is a Tailwind palette family such as `blue`.
pub fn is_palette_family(family: &str) -> bool {
    PALETTE_FAMILIES.iter().any(|(name, _, _)| *name == family)
}

/// The approximate color of a palette entry such as `blue-600`, `white` or
/// `black`.
pub fn palette_color(name: &str) -> Option<Oklch> {
    match name {
        "white" => return Some(Oklch::new(1.0, 0.0, 0.0)),
        "black" => return Some(Oklch::new(0.0, 0.0, 0.0)),
        _ => {}
    }
    let (family, shade) = name.rsplit_once('-')?;
    let (_, hue, chroma) = PALETTE_FAMILIES
        .iter()
        .find(|(entry, _, _)| *entry == family)?;
    let (_, lightness, share) = PALETTE_SHADES
        .iter()
        .find(|(entry, _, _)| *entry == shade)?;
    Some(Oklch::new(*lightness, chroma * share, *hue))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hex_and_oklch() {
        let blue = parse_color("#2563eb").expect("hex");
        assert!((blue.h - 264.0).abs() < 3.0, "hue {}", blue.h);
        assert!(blue.c > 0.15);
        let same = parse_color("oklch(54.6% 0.245 262.881)").expect("oklch");
        assert!(same.same_family(&blue, 10.0));
        let short = parse_color("#fff").expect("short hex");
        assert!(short.is_achromatic());
        assert!((short.l - 1.0).abs() < 0.01);
        assert!(parse_color("#12345").is_none());
        assert!(parse_color("tomato").is_none());
        assert!(parse_color("rgb(37, 99, 235)").expect("rgb").same_as(&blue));
    }

    #[test]
    fn palette_hues_are_close_to_real_colors() {
        let palette = palette_color("blue-600").expect("blue-600");
        let real = parse_color("#2563eb").expect("hex");
        assert!(palette.same_family(&real, 10.0));
        let sky = parse_color("#0284c7").expect("sky");
        assert!(sky.same_family(&palette, 30.0));
        let red = parse_color("#dc2626").expect("red");
        assert!(!red.same_family(&palette, 30.0));
        assert!(palette_color("white").expect("white").is_achromatic());
        assert!(palette_color("blue-650").is_none());
        assert!(is_palette_family("emerald"));
    }
}
