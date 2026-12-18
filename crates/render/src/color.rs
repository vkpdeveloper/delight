//! Color math for the contrast check, following WCAG 2.2.
//!
//! The page reports colors as the browser computed them (`rgb()` or
//! `rgba()` channels in 0 to 255 and alpha in 0 to 1). The ratio and the
//! large-text rule are decided here, so they are tested once, in Rust.

use serde::{Deserialize, Serialize};

/// An sRGB color with straight alpha, as the browser computes it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rgba {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    #[serde(default = "opaque")]
    pub a: f64,
}

fn opaque() -> f64 {
    1.0
}

impl Rgba {
    pub const WHITE: Self = Self {
        r: 255.0,
        g: 255.0,
        b: 255.0,
        a: 1.0,
    };

    pub fn rgb(r: f64, g: f64, b: f64) -> Self {
        Self { r, g, b, a: 1.0 }
    }

    /// Paints `self` over an opaque `below`.
    pub fn over(self, below: Self) -> Self {
        let a = self.a.clamp(0.0, 1.0);
        let mix = |top: f64, bottom: f64| top * a + bottom * (1.0 - a);
        Self {
            r: mix(self.r, below.r),
            g: mix(self.g, below.g),
            b: mix(self.b, below.b),
            a: 1.0,
        }
    }

    /// Relative luminance of the color painted over `below`.
    pub fn luminance_over(self, below: Self) -> f64 {
        let flat = self.over(below);
        let channel = |value: f64| {
            let c = (value / 255.0).clamp(0.0, 1.0);
            if c <= 0.040_45 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            }
        };
        0.2126 * channel(flat.r) + 0.7152 * channel(flat.g) + 0.0722 * channel(flat.b)
    }

    /// `#rrggbb`, for messages.
    pub fn hex(self) -> String {
        let byte = |value: f64| value.round().clamp(0.0, 255.0) as u8;
        format!(
            "#{:02x}{:02x}{:02x}",
            byte(self.r),
            byte(self.g),
            byte(self.b)
        )
    }
}

/// The contrast ratio between text and its background, 1 to 21. The
/// background is flattened over white first, then the text over the
/// flattened background, the way the page shows them.
pub fn contrast_ratio(text: Rgba, background: Rgba) -> f64 {
    let background = background.over(Rgba::WHITE);
    let text = text.over(background);
    let a = text.luminance_over(background) + 0.05;
    let b = background.luminance_over(Rgba::WHITE) + 0.05;
    if a > b { a / b } else { b / a }
}

/// WCAG large text: at least 24 px, or at least 18.66 px (14 pt) and bold.
pub fn is_large_text(font_size_px: f64, font_weight: f64) -> bool {
    font_size_px >= 24.0 || (font_size_px >= 18.66 && font_weight >= 700.0)
}

/// The ratio text needs at AA: 4.5, or 3 for large text.
pub fn required_ratio(font_size_px: f64, font_weight: f64) -> f64 {
    if is_large_text(font_size_px, font_weight) {
        3.0
    } else {
        4.5
    }
}

/// Rounds a ratio down to two decimals, so 4.499 never reads as 4.5.
pub fn floor2(ratio: f64) -> f64 {
    (ratio * 100.0).floor() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn black_on_white_is_21() {
        let ratio = contrast_ratio(Rgba::rgb(0.0, 0.0, 0.0), Rgba::WHITE);
        assert!((ratio - 21.0).abs() < 1e-9, "{ratio}");
    }

    #[test]
    fn same_color_is_1() {
        let gray = Rgba::rgb(119.0, 119.0, 119.0);
        assert!((contrast_ratio(gray, gray) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn known_gray_pair() {
        // #767676 on white is the classic 4.54:1.
        let ratio = contrast_ratio(Rgba::rgb(118.0, 118.0, 118.0), Rgba::WHITE);
        assert_eq!(floor2(ratio), 4.54);
    }

    #[test]
    fn translucent_text_is_flattened() {
        let half_black = Rgba {
            r: 0.0,
            g: 0.0,
            b: 0.0,
            a: 0.5,
        };
        let ratio = contrast_ratio(half_black, Rgba::WHITE);
        // 50% black over white is #808080, about 3.95:1.
        assert!((3.9..4.0).contains(&ratio), "{ratio}");
    }

    #[test]
    fn large_text_rule() {
        assert!(is_large_text(24.0, 400.0));
        assert!(is_large_text(18.67, 700.0));
        assert!(!is_large_text(18.67, 400.0));
        assert_eq!(required_ratio(16.0, 400.0), 4.5);
        assert_eq!(required_ratio(32.0, 400.0), 3.0);
    }

    #[test]
    fn hex_rounds() {
        assert_eq!(Rgba::rgb(255.0, 0.4, 16.0).hex(), "#ff0010");
    }
}
