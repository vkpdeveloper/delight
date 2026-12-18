//! What a Tailwind class does, as far as lint needs to know.
//!
//! The full class-to-property mapping lives in the Tailwind crate (W1-05).
//! Lint needs a smaller answer for each class: is it known at all, is it a
//! raw color or an arbitrary value, is it a layout utility that places an
//! element in its parent (always allowed on an instance), and which
//! registry properties it sets (to judge restyling and match variants).
//!
//! [`ClassResolver`] is the seam; [`BuiltinClasses`] is the stand-in.

use crate::color::{Oklch, is_palette_family, palette_color, parse_color};
use std::collections::BTreeSet;

/// How a class relates to an element's look.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClassGroup {
    /// Places or sizes the element within its parent (`w-full`, `flex-1`,
    /// `self-end`, margins). Allowed on instances.
    Layout,
    /// Sets the element's own look or box: color, spacing, radius, type.
    Style,
    /// Motion, cursor and interaction utilities that change no design
    /// property.
    Behavior,
    /// Not a utility Delight knows.
    Unknown,
}

/// The value a class carries.
#[derive(Clone, Debug, PartialEq)]
pub enum ClassValue {
    None,
    /// A theme token, such as `primary` in `bg-primary`.
    Theme(String),
    /// A default palette color, such as `blue-600` or `white`.
    Palette {
        name: String,
        color: Oklch,
    },
    /// A length on the spacing scale, in pixels.
    Length(f64),
    /// A named value such as `full`, `lg` or `center`.
    Keyword(String),
    /// An arbitrary value in brackets, with its color when it is one and
    /// its length in pixels when it is one.
    Arbitrary {
        inner: String,
        color: Option<Oklch>,
        px: Option<f64>,
    },
}

/// One class, taken apart.
#[derive(Clone, Debug, PartialEq)]
pub struct ClassInfo {
    /// The class as written.
    pub class: String,
    /// Variants before the utility, such as `md` and `hover`.
    pub modifiers: Vec<String>,
    /// The utility without modifiers, `!` or a leading `-`.
    pub utility: String,
    pub group: ClassGroup,
    /// Registry property keys it sets (base keys, no breakpoint).
    pub props: Vec<&'static str>,
    pub value: ClassValue,
}

const BREAKPOINT_NAMES: [&str; 5] = ["sm", "md", "lg", "xl", "2xl"];

impl ClassInfo {
    pub fn is_known(&self) -> bool {
        self.group != ClassGroup::Unknown
    }

    pub fn is_arbitrary(&self) -> bool {
        matches!(self.value, ClassValue::Arbitrary { .. })
    }

    /// A palette color or an arbitrary color: a color that is not a token.
    pub fn raw_color(&self) -> Option<Oklch> {
        match &self.value {
            ClassValue::Palette { color, .. } => Some(*color),
            ClassValue::Arbitrary {
                color: Some(color), ..
            } => Some(*color),
            _ => None,
        }
    }

    pub fn is_raw_color(&self) -> bool {
        self.raw_color().is_some()
    }

    /// `white` and `black` are raw colors too, but often deliberate.
    pub fn is_plain_white_or_black(&self) -> bool {
        matches!(&self.value, ClassValue::Palette { name, .. } if name == "white" || name == "black")
    }

    /// The breakpoint modifier, if any.
    pub fn breakpoint(&self) -> Option<&str> {
        self.modifiers
            .iter()
            .map(String::as_str)
            .find(|m| BREAKPOINT_NAMES.contains(m))
    }

    /// The first state modifier (`hover`, `disabled`, `dark`), if any.
    pub fn state(&self) -> Option<&str> {
        self.modifiers
            .iter()
            .map(String::as_str)
            .find(|m| !BREAKPOINT_NAMES.contains(m))
    }

    /// Whether the class applies in the element's resting state at every
    /// width (no modifiers).
    pub fn is_base(&self) -> bool {
        self.modifiers.is_empty()
    }

    /// The class's length in pixels, from the scale or an arbitrary value.
    pub fn px(&self) -> Option<f64> {
        match &self.value {
            ClassValue::Length(px) => Some(*px),
            ClassValue::Arbitrary { px, .. } => *px,
            _ => None,
        }
    }

    /// The utility's prefix before its value, such as `p` in `p-[18px]`.
    pub fn prefix(&self) -> &str {
        match &self.value {
            ClassValue::Arbitrary { .. } => self
                .utility
                .split_once("-[")
                .map_or(self.utility.as_str(), |(prefix, _)| prefix),
            ClassValue::Palette { name, .. } => self
                .utility
                .find(&format!("-{name}"))
                .map_or(self.utility.as_str(), |index| &self.utility[..index]),
            _ => self
                .utility
                .rsplit_once('-')
                .map_or(self.utility.as_str(), |(prefix, _)| prefix),
        }
    }
}

/// Tells lint what a class does.
pub trait ClassResolver {
    fn classify(&self, class: &str) -> ClassInfo;
}

/// The built-in table of Tailwind v4 utilities, plus the project's theme
/// tokens.
#[derive(Clone, Debug, Default)]
pub struct BuiltinClasses {
    theme: BTreeSet<String>,
}

/// Color token names every shadcn theme defines.
const SHADCN_TOKENS: &[&str] = &[
    "background",
    "foreground",
    "card",
    "card-foreground",
    "popover",
    "popover-foreground",
    "primary",
    "primary-foreground",
    "secondary",
    "secondary-foreground",
    "muted",
    "muted-foreground",
    "accent",
    "accent-foreground",
    "destructive",
    "destructive-foreground",
    "border",
    "input",
    "ring",
    "chart-1",
    "chart-2",
    "chart-3",
    "chart-4",
    "chart-5",
    "sidebar",
    "sidebar-foreground",
    "sidebar-primary",
    "sidebar-primary-foreground",
    "sidebar-accent",
    "sidebar-accent-foreground",
    "sidebar-border",
    "sidebar-ring",
];

impl BuiltinClasses {
    /// A resolver that also knows the given theme token names (`primary`,
    /// `button-primary-fill`), written without `--`.
    pub fn with_theme(tokens: impl IntoIterator<Item = String>) -> Self {
        Self {
            theme: tokens.into_iter().collect(),
        }
    }

    fn is_theme_token(&self, name: &str) -> bool {
        self.theme.contains(name) || SHADCN_TOKENS.contains(&name)
    }
}

impl ClassResolver for BuiltinClasses {
    fn classify(&self, class: &str) -> ClassInfo {
        let (modifiers, utility) = split_modifiers(class);
        let utility = utility.trim_start_matches('!').trim_end_matches('!');
        let utility = utility.strip_prefix('-').unwrap_or(utility);
        let (group, props, value) = self.utility(utility);
        ClassInfo {
            class: class.to_owned(),
            modifiers,
            utility: utility.to_owned(),
            group,
            props,
            value,
        }
    }
}

/// Splits `md:hover:bg-primary` into `[md, hover]` and `bg-primary`, leaving
/// colons inside brackets and parentheses alone.
fn split_modifiers(class: &str) -> (Vec<String>, &str) {
    let mut modifiers = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    for (index, c) in class.char_indices() {
        match c {
            '[' | '(' => depth += 1,
            ']' | ')' => depth -= 1,
            ':' if depth == 0 => {
                modifiers.push(class[start..index].to_owned());
                start = index + 1;
            }
            _ => {}
        }
    }
    (modifiers, &class[start..])
}

type Classified = (ClassGroup, Vec<&'static str>, ClassValue);

fn known(group: ClassGroup, props: &[&'static str], value: ClassValue) -> Classified {
    (group, props.to_vec(), value)
}

fn unknown() -> Classified {
    (ClassGroup::Unknown, Vec::new(), ClassValue::None)
}

fn keyword(value: &str) -> ClassValue {
    ClassValue::Keyword(value.to_owned())
}

/// Utilities that are complete words, with their group and properties.
const EXACT: &[(&str, ClassGroup, &[&str])] = &[
    ("flex", ClassGroup::Style, &["layout"]),
    ("inline-flex", ClassGroup::Style, &["layout"]),
    ("grid", ClassGroup::Style, &["layout"]),
    ("inline-grid", ClassGroup::Style, &["layout"]),
    ("block", ClassGroup::Style, &["layout"]),
    ("inline-block", ClassGroup::Style, &["layout"]),
    ("inline", ClassGroup::Style, &["layout"]),
    ("contents", ClassGroup::Style, &["layout"]),
    ("flow-root", ClassGroup::Style, &["layout"]),
    ("hidden", ClassGroup::Layout, &[]),
    ("table", ClassGroup::Style, &[]),
    ("flex-row", ClassGroup::Style, &["direction"]),
    ("flex-col", ClassGroup::Style, &["direction"]),
    ("flex-row-reverse", ClassGroup::Style, &["direction"]),
    ("flex-col-reverse", ClassGroup::Style, &["direction"]),
    ("flex-wrap", ClassGroup::Style, &["wrap"]),
    ("flex-nowrap", ClassGroup::Style, &["wrap"]),
    ("flex-wrap-reverse", ClassGroup::Style, &["wrap"]),
    ("flex-1", ClassGroup::Layout, &["widthMode"]),
    ("flex-auto", ClassGroup::Layout, &["widthMode"]),
    ("flex-initial", ClassGroup::Layout, &["widthMode"]),
    ("flex-none", ClassGroup::Layout, &["widthMode"]),
    ("grow", ClassGroup::Layout, &["widthMode"]),
    ("shrink", ClassGroup::Layout, &[]),
    ("relative", ClassGroup::Layout, &["position"]),
    ("absolute", ClassGroup::Layout, &["position"]),
    ("fixed", ClassGroup::Layout, &["position"]),
    ("sticky", ClassGroup::Layout, &["position"]),
    ("static", ClassGroup::Layout, &["position"]),
    ("isolate", ClassGroup::Behavior, &[]),
    ("container", ClassGroup::Layout, &["maxWidth"]),
    ("truncate", ClassGroup::Style, &["textWrap"]),
    ("underline", ClassGroup::Style, &[]),
    ("overline", ClassGroup::Style, &[]),
    ("line-through", ClassGroup::Style, &[]),
    ("no-underline", ClassGroup::Style, &[]),
    ("italic", ClassGroup::Style, &[]),
    ("not-italic", ClassGroup::Style, &[]),
    ("uppercase", ClassGroup::Style, &[]),
    ("lowercase", ClassGroup::Style, &[]),
    ("capitalize", ClassGroup::Style, &[]),
    ("normal-case", ClassGroup::Style, &[]),
    ("antialiased", ClassGroup::Style, &[]),
    ("subpixel-antialiased", ClassGroup::Style, &[]),
    ("tabular-nums", ClassGroup::Style, &[]),
    ("sr-only", ClassGroup::Behavior, &[]),
    ("not-sr-only", ClassGroup::Behavior, &[]),
    ("visible", ClassGroup::Layout, &[]),
    ("invisible", ClassGroup::Layout, &[]),
    ("collapse", ClassGroup::Layout, &[]),
    ("transition", ClassGroup::Behavior, &[]),
    ("transform", ClassGroup::Behavior, &[]),
    ("resize", ClassGroup::Behavior, &[]),
    ("group", ClassGroup::Behavior, &[]),
    ("peer", ClassGroup::Behavior, &[]),
    ("outline", ClassGroup::Style, &[]),
    ("ring", ClassGroup::Style, &[]),
    ("ring-inset", ClassGroup::Style, &[]),
    ("shadow", ClassGroup::Style, &["shadow"]),
    ("rounded", ClassGroup::Style, &["radius"]),
    ("border", ClassGroup::Style, &["strokeWidth"]),
    ("border-x", ClassGroup::Style, &["strokeWidth"]),
    ("border-y", ClassGroup::Style, &["strokeWidth"]),
    ("border-t", ClassGroup::Style, &["strokeWidth"]),
    ("border-r", ClassGroup::Style, &["strokeWidth"]),
    ("border-b", ClassGroup::Style, &["strokeWidth"]),
    ("border-l", ClassGroup::Style, &["strokeWidth"]),
    ("border-s", ClassGroup::Style, &["strokeWidth"]),
    ("border-e", ClassGroup::Style, &["strokeWidth"]),
    ("grayscale", ClassGroup::Style, &[]),
    ("invert", ClassGroup::Style, &[]),
    ("blur", ClassGroup::Style, &[]),
    ("appearance-none", ClassGroup::Behavior, &[]),
    ("bg-clip-text", ClassGroup::Style, &[]),
];

/// Prefixes whose value is not checked: interaction, motion and structure
/// utilities that change no design property.
const BEHAVIOR_PREFIXES: &[&str] = &[
    "transition",
    "duration",
    "delay",
    "ease",
    "animate",
    "cursor",
    "select",
    "pointer-events",
    "touch",
    "scroll",
    "snap",
    "will-change",
    "overscroll",
    "z",
    "appearance",
    "field-sizing",
    "outline-offset",
    "ring-offset",
    "origin",
    "translate",
    "translate-x",
    "translate-y",
    "scale",
    "scale-x",
    "scale-y",
    "rotate",
    "skew",
    "backdrop",
    "mix-blend",
    "bg-blend",
    "content",
    "list",
    "break",
    "whitespace",
    "hyphens",
    "box",
    "float",
    "clear",
    "forced-color-adjust",
    "accent",
    "caret",
    "fill",
    "stroke",
    "underline-offset",
    "decoration",
    "indent",
    "line-clamp",
    "columns",
    "table",
    "border-collapse",
    "border-spacing",
    "caption",
    "object",
    "aspect",
    "overflow",
    "overflow-x",
    "overflow-y",
    "text-ellipsis",
    "text-clip",
    "align",
    "inset-ring",
    "inset-shadow",
    "drop-shadow",
    "brightness",
    "contrast",
    "saturate",
    "hue-rotate",
    "sepia",
    "mask",
    "perspective",
    "transform-style",
    "backface",
    "isolation",
];

/// Layout utilities that place an element in its parent.
const PLACEMENT_PREFIXES: &[&str] = &[
    "self",
    "justify-self",
    "place-self",
    "order",
    "col",
    "col-span",
    "col-start",
    "col-end",
    "row",
    "row-span",
    "row-start",
    "row-end",
    "basis",
    "grow",
    "shrink",
    "flex",
];

/// Utilities that lay out children: `items-center`, `justify-between`.
const ALIGN_PREFIXES: &[(&str, &[&str])] = &[
    ("items", &["alignItems"]),
    ("justify", &["justifyContent"]),
    ("justify-items", &[]),
    ("content", &[]),
    ("place-content", &[]),
    ("place-items", &[]),
    ("grid-flow", &[]),
    ("auto-cols", &[]),
    ("auto-rows", &[]),
];

/// Spacing utilities and the registry properties they set.
const SPACING: &[(&str, ClassGroup, &[&str])] = &[
    (
        "p",
        ClassGroup::Style,
        &["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
    ),
    ("px", ClassGroup::Style, &["paddingLeft", "paddingRight"]),
    ("py", ClassGroup::Style, &["paddingTop", "paddingBottom"]),
    ("pt", ClassGroup::Style, &["paddingTop"]),
    ("pr", ClassGroup::Style, &["paddingRight"]),
    ("pb", ClassGroup::Style, &["paddingBottom"]),
    ("pl", ClassGroup::Style, &["paddingLeft"]),
    ("ps", ClassGroup::Style, &["paddingLeft"]),
    ("pe", ClassGroup::Style, &["paddingRight"]),
    ("gap", ClassGroup::Style, &["gap"]),
    ("gap-x", ClassGroup::Style, &["columnGap"]),
    ("gap-y", ClassGroup::Style, &["rowGap"]),
    ("space-x", ClassGroup::Style, &["gap"]),
    ("space-y", ClassGroup::Style, &["gap"]),
    ("m", ClassGroup::Layout, &[]),
    ("mx", ClassGroup::Layout, &[]),
    ("my", ClassGroup::Layout, &[]),
    ("mt", ClassGroup::Layout, &[]),
    ("mr", ClassGroup::Layout, &[]),
    ("mb", ClassGroup::Layout, &[]),
    ("ml", ClassGroup::Layout, &[]),
    ("ms", ClassGroup::Layout, &[]),
    ("me", ClassGroup::Layout, &[]),
    ("inset", ClassGroup::Layout, &["x", "y"]),
    ("inset-x", ClassGroup::Layout, &["x"]),
    ("inset-y", ClassGroup::Layout, &["y"]),
    ("top", ClassGroup::Layout, &["y"]),
    ("bottom", ClassGroup::Layout, &["y"]),
    ("left", ClassGroup::Layout, &["x"]),
    ("right", ClassGroup::Layout, &["x"]),
    ("start", ClassGroup::Layout, &["x"]),
    ("end", ClassGroup::Layout, &["x"]),
    ("w", ClassGroup::Style, &["width"]),
    ("h", ClassGroup::Style, &["height"]),
    ("size", ClassGroup::Style, &["width", "height"]),
    ("min-w", ClassGroup::Style, &["minWidth"]),
    ("max-w", ClassGroup::Style, &["maxWidth"]),
    ("min-h", ClassGroup::Style, &["minHeight"]),
    ("max-h", ClassGroup::Style, &["maxHeight"]),
];

/// Size keywords that make an element follow its parent or content.
const FLUID_SIZES: &[&str] = &[
    "full", "auto", "fit", "min", "max", "screen", "svw", "lvw", "dvw", "svh", "lvh", "dvh", "px",
];

/// Named sizes for `max-w-*` and friends.
const NAMED_SIZES: &[&str] = &[
    "3xs", "2xs", "xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "prose",
    "none",
];

/// Colors that are keywords, not raw colors.
const COLOR_KEYWORDS: &[&str] = &["transparent", "current", "inherit", "none"];

/// Radius names and their size in pixels.
pub(crate) const RADII: &[(&str, f64)] = &[
    ("none", 0.0),
    ("xs", 2.0),
    ("sm", 4.0),
    ("md", 6.0),
    ("lg", 8.0),
    ("xl", 12.0),
    ("2xl", 16.0),
    ("3xl", 24.0),
    ("4xl", 32.0),
    ("full", 9999.0),
];

const FONT_SIZES: &[&str] = &[
    "xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl", "9xl",
];

impl BuiltinClasses {
    fn utility(&self, utility: &str) -> Classified {
        if utility.is_empty() {
            return unknown();
        }
        if utility.starts_with('[') {
            return arbitrary_property(utility);
        }
        if let Some((_, group, props)) = EXACT.iter().find(|(name, _, _)| *name == utility) {
            return known(*group, props, ClassValue::None);
        }
        // Prefixes are tried longest first so `gap-x-2` is not read as `gap`.
        let mut splits: Vec<(&str, &str)> = utility
            .match_indices('-')
            .map(|(index, _)| (&utility[..index], &utility[index + 1..]))
            .collect();
        splits.reverse();
        for (prefix, value) in splits {
            if value.is_empty() {
                continue;
            }
            if let Some(result) = self.prefixed(prefix, value) {
                return result;
            }
        }
        unknown()
    }

    fn prefixed(&self, prefix: &str, value: &str) -> Option<Classified> {
        if let Some((_, group, props)) = SPACING.iter().find(|(name, _, _)| *name == prefix) {
            return spacing(prefix, *group, props, value);
        }
        match prefix {
            "bg" => return Some(self.background(value)),
            "text" => return Some(self.text(value)),
            "border" | "border-x" | "border-y" | "border-t" | "border-r" | "border-b"
            | "border-l" | "border-s" | "border-e" => return Some(self.border(value)),
            "rounded" | "rounded-t" | "rounded-r" | "rounded-b" | "rounded-l" | "rounded-tl"
            | "rounded-tr" | "rounded-br" | "rounded-bl" | "rounded-s" | "rounded-e"
            | "rounded-ss" | "rounded-se" | "rounded-es" | "rounded-ee" => {
                return Some(radius(value));
            }
            "shadow" => return Some(self.shadow(value)),
            "ring" | "outline" | "divide" | "divide-x" | "divide-y" | "placeholder" | "from"
            | "via" | "to" => return Some(self.decoration(value)),
            "font" => return Some(self.font(value)),
            "leading" => return Some(scale_or_arbitrary(&["lineHeight"], value)),
            "tracking" => return Some(scale_or_arbitrary(&["letterSpacing"], value)),
            "opacity" => {
                return Some(if value.starts_with('[') {
                    known(ClassGroup::Style, &["opacity"], arbitrary_value(value))
                } else if value.bytes().all(|b| b.is_ascii_digit()) {
                    known(ClassGroup::Style, &["opacity"], keyword(value))
                } else {
                    unknown()
                });
            }
            "grid-cols" => return Some(count_or_arbitrary(&["gridColumns"], value)),
            "grid-rows" => return Some(count_or_arbitrary(&["gridRows"], value)),
            "object" if matches!(value, "cover" | "contain" | "fill" | "none" | "scale-down") => {
                return Some(known(ClassGroup::Style, &["objectFit"], keyword(value)));
            }
            _ => {}
        }
        if let Some((_, props)) = ALIGN_PREFIXES.iter().find(|(name, _)| *name == prefix) {
            return Some(known(ClassGroup::Style, props, keyword(value)));
        }
        if PLACEMENT_PREFIXES.contains(&prefix) {
            let value = if value.starts_with('[') {
                arbitrary_value(value)
            } else {
                keyword(value)
            };
            return Some(known(ClassGroup::Layout, &[], value));
        }
        if BEHAVIOR_PREFIXES.contains(&prefix) {
            let value = if value.starts_with('[') {
                arbitrary_value(value)
            } else {
                keyword(value)
            };
            return Some(known(ClassGroup::Behavior, &[], value));
        }
        None
    }

    /// A color value such as `primary`, `blue-600/90`, `[#4f46e5]` or
    /// `(--brand)`. `None` when the value is not a color.
    fn color(&self, value: &str) -> Option<ClassValue> {
        if value.starts_with('[') {
            let inner = bracket_inner(value);
            let text = inner.strip_prefix("color:").unwrap_or(inner);
            return parse_color(text).map(|color| ClassValue::Arbitrary {
                inner: inner.to_owned(),
                color: Some(color),
                px: None,
            });
        }
        if value.starts_with('(') {
            return Some(ClassValue::Theme(
                value
                    .trim_start_matches('(')
                    .trim_end_matches(')')
                    .trim_start_matches("--")
                    .to_owned(),
            ));
        }
        let base = strip_opacity(value);
        if self.theme.contains(base) {
            return Some(ClassValue::Theme(base.to_owned()));
        }
        if let Some(color) = palette_color(base) {
            return Some(ClassValue::Palette {
                name: base.to_owned(),
                color,
            });
        }
        if COLOR_KEYWORDS.contains(&base) {
            return Some(keyword(base));
        }
        if self.is_theme_token(base) {
            return Some(ClassValue::Theme(base.to_owned()));
        }
        None
    }

    fn background(&self, value: &str) -> Classified {
        match value {
            "cover" | "contain" | "center" | "top" | "bottom" | "left" | "right" | "repeat"
            | "no-repeat" | "repeat-x" | "repeat-y" | "fixed" | "local" | "scroll" | "auto"
            | "clip-text" | "origin-border" | "origin-padding" | "origin-content" => {
                return known(ClassGroup::Style, &[], keyword(value));
            }
            _ => {}
        }
        if value.starts_with("gradient-to-")
            || value.starts_with("linear-")
            || value.starts_with("radial")
            || value.starts_with("conic")
        {
            return known(ClassGroup::Style, &["fill"], keyword(value));
        }
        match self.color(value) {
            Some(color) => known(ClassGroup::Style, &["fill"], color),
            None if value.starts_with('[') => {
                known(ClassGroup::Style, &["fill"], arbitrary_value(value))
            }
            None => unknown(),
        }
    }

    fn text(&self, value: &str) -> Classified {
        if FONT_SIZES.contains(&strip_opacity(value)) {
            return known(
                ClassGroup::Style,
                &["fontSize", "lineHeight"],
                keyword(value),
            );
        }
        match value {
            "left" | "center" | "right" | "justify" | "start" | "end" => {
                return known(ClassGroup::Style, &["textAlign"], keyword(value));
            }
            "wrap" | "nowrap" | "balance" | "pretty" | "ellipsis" | "clip" => {
                return known(ClassGroup::Style, &["textWrap"], keyword(value));
            }
            _ => {}
        }
        if let Some(color) = self.color(value) {
            return known(ClassGroup::Style, &["color"], color);
        }
        if value.starts_with('[') {
            return known(ClassGroup::Style, &["fontSize"], arbitrary_value(value));
        }
        unknown()
    }

    fn border(&self, value: &str) -> Classified {
        if value.bytes().all(|b| b.is_ascii_digit()) {
            return known(ClassGroup::Style, &["strokeWidth"], keyword(value));
        }
        if matches!(
            value,
            "solid" | "dashed" | "dotted" | "double" | "hidden" | "none"
        ) {
            return known(ClassGroup::Style, &[], keyword(value));
        }
        if let Some(color) = self.color(value) {
            return known(ClassGroup::Style, &["stroke"], color);
        }
        if value.starts_with('[') {
            return known(ClassGroup::Style, &["strokeWidth"], arbitrary_value(value));
        }
        unknown()
    }

    fn shadow(&self, value: &str) -> Classified {
        if matches!(
            value,
            "2xs" | "xs" | "sm" | "md" | "lg" | "xl" | "2xl" | "inner" | "none"
        ) {
            return known(ClassGroup::Style, &["shadow"], keyword(value));
        }
        if let Some(color) = self.color(value) {
            return known(ClassGroup::Style, &["shadow"], color);
        }
        if value.starts_with('[') {
            return known(ClassGroup::Style, &["shadow"], arbitrary_value(value));
        }
        unknown()
    }

    /// `ring-*`, `outline-*`, `divide-*` and gradient stops: a width, a
    /// style keyword or a color.
    fn decoration(&self, value: &str) -> Classified {
        if value.bytes().all(|b| b.is_ascii_digit())
            || matches!(
                value,
                "none" | "hidden" | "dashed" | "dotted" | "double" | "solid" | "inset"
            )
        {
            return known(ClassGroup::Style, &[], keyword(value));
        }
        if let Some(color) = self.color(value) {
            return known(ClassGroup::Style, &[], color);
        }
        if value.starts_with('[') {
            return known(ClassGroup::Style, &[], arbitrary_value(value));
        }
        unknown()
    }

    fn font(&self, value: &str) -> Classified {
        match value {
            "thin" | "extralight" | "light" | "normal" | "medium" | "semibold" | "bold"
            | "extrabold" | "black" => known(ClassGroup::Style, &["fontWeight"], keyword(value)),
            "sans" | "serif" | "mono" => known(ClassGroup::Style, &["fontFamily"], keyword(value)),
            _ if value.starts_with('[') => {
                known(ClassGroup::Style, &["fontFamily"], arbitrary_value(value))
            }
            _ if value.starts_with('(') || self.theme.contains(value) => known(
                ClassGroup::Style,
                &["fontFamily"],
                ClassValue::Theme(value.to_owned()),
            ),
            _ => unknown(),
        }
    }
}

fn strip_opacity(value: &str) -> &str {
    value.split_once('/').map_or(value, |(base, _)| base)
}

fn bracket_inner(value: &str) -> &str {
    let value = strip_opacity_after_bracket(value);
    value
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(value)
}

/// `[#fff]/50` keeps only `[#fff]`.
fn strip_opacity_after_bracket(value: &str) -> &str {
    match value.rfind(']') {
        Some(index) => &value[..=index],
        None => value,
    }
}

/// Parses a CSS length in pixels (`18px`, `1.5rem`, `0`).
pub fn parse_px(text: &str) -> Option<f64> {
    let text = text.trim();
    if let Some(number) = text.strip_suffix("px") {
        return number.parse().ok();
    }
    if let Some(number) = text.strip_suffix("rem") {
        return number.parse::<f64>().ok().map(|rem| rem * 16.0);
    }
    if text == "0" {
        return Some(0.0);
    }
    None
}

fn arbitrary_value(value: &str) -> ClassValue {
    let inner = bracket_inner(value);
    ClassValue::Arbitrary {
        inner: inner.to_owned(),
        color: parse_color(inner.strip_prefix("color:").unwrap_or(inner)),
        px: parse_px(inner.strip_prefix("length:").unwrap_or(inner)),
    }
}

/// `[mask-type:luminance]` sets a CSS property directly.
fn arbitrary_property(utility: &str) -> Classified {
    let inner = bracket_inner(utility);
    if !inner.contains(':') {
        return unknown();
    }
    known(
        ClassGroup::Style,
        &[],
        ClassValue::Arbitrary {
            inner: inner.to_owned(),
            color: None,
            px: None,
        },
    )
}

/// A spacing value: `4`, `1.5`, `px`, `1/2`, `full`, `[18px]` or `(--gutter)`.
fn spacing(
    prefix: &str,
    group: ClassGroup,
    props: &[&'static str],
    value: &str,
) -> Option<Classified> {
    let sizing = matches!(
        prefix,
        "w" | "h" | "size" | "min-w" | "max-w" | "min-h" | "max-h"
    );
    if value.starts_with('[') {
        return Some(known(group, props, arbitrary_value(value)));
    }
    if value.starts_with('(') {
        return Some(known(group, props, ClassValue::Theme(value.to_owned())));
    }
    if value == "px" {
        return Some(known(group, props, ClassValue::Length(1.0)));
    }
    if let Some(steps) = scale_steps(value) {
        return Some(known(group, props, ClassValue::Length(steps * 4.0)));
    }
    if sizing && (FLUID_SIZES.contains(&value) || is_fraction(value)) {
        // `w-full` and friends follow the parent: layout, not styling.
        let mode: &[&'static str] = match prefix {
            "w" | "min-w" | "max-w" => &["widthMode"],
            "h" | "min-h" | "max-h" => &["heightMode"],
            _ => &["widthMode", "heightMode"],
        };
        return Some(known(ClassGroup::Layout, mode, keyword(value)));
    }
    if sizing && NAMED_SIZES.contains(&value) {
        return Some(known(group, props, keyword(value)));
    }
    if group == ClassGroup::Layout && (value == "auto" || value == "full" || is_fraction(value)) {
        return Some(known(group, props, keyword(value)));
    }
    None
}

/// `4` is 4 steps, `1.5` is 1.5 steps. Steps are multiples of 0.25.
fn scale_steps(value: &str) -> Option<f64> {
    if !value.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    let steps: f64 = value.parse().ok()?;
    ((steps * 4.0).fract() == 0.0).then_some(steps)
}

fn is_fraction(value: &str) -> bool {
    value.split_once('/').is_some_and(|(a, b)| {
        !a.is_empty()
            && !b.is_empty()
            && a.bytes().all(|c| c.is_ascii_digit())
            && b.bytes().all(|c| c.is_ascii_digit())
    })
}

fn radius(value: &str) -> Classified {
    if value.starts_with('[') {
        return known(ClassGroup::Style, &["radius"], arbitrary_value(value));
    }
    match RADII.iter().find(|(name, _)| *name == value) {
        Some((_, px)) => known(ClassGroup::Style, &["radius"], ClassValue::Length(*px)),
        None if value.starts_with('(') => known(
            ClassGroup::Style,
            &["radius"],
            ClassValue::Theme(value.to_owned()),
        ),
        None => unknown(),
    }
}

fn scale_or_arbitrary(props: &[&'static str], value: &str) -> Classified {
    if value.starts_with('[') {
        known(ClassGroup::Style, props, arbitrary_value(value))
    } else if value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.')
    {
        known(ClassGroup::Style, props, keyword(value))
    } else {
        unknown()
    }
}

fn count_or_arbitrary(props: &[&'static str], value: &str) -> Classified {
    if value.starts_with('[') {
        known(ClassGroup::Style, props, arbitrary_value(value))
    } else if value == "none" || value == "subgrid" || value.bytes().all(|b| b.is_ascii_digit()) {
        known(ClassGroup::Style, props, keyword(value))
    } else {
        unknown()
    }
}

/// Whether `family` is a palette family; re-exported for callers that
/// name colors in messages.
pub fn is_palette_name(name: &str) -> bool {
    name == "white"
        || name == "black"
        || name
            .rsplit_once('-')
            .is_some_and(|(family, _)| is_palette_family(family))
}

/// Splits a class string on whitespace.
pub fn split_classes(classes: &str) -> Vec<&str> {
    classes.split_whitespace().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn classes() -> BuiltinClasses {
        BuiltinClasses::with_theme([String::from("button-primary-fill")])
    }

    #[test]
    fn reads_colors() {
        let c = classes();
        let raw = c.classify("bg-blue-600");
        assert_eq!(raw.props, ["fill"]);
        assert!(raw.is_raw_color());
        let token = c.classify("hover:bg-primary/90");
        assert_eq!(token.value, ClassValue::Theme(String::from("primary")));
        assert_eq!(token.state(), Some("hover"));
        assert!(!token.is_raw_color());
        assert_eq!(
            c.classify("bg-button-primary-fill").value,
            ClassValue::Theme(String::from("button-primary-fill"))
        );
        let arbitrary = c.classify("bg-[#4f46e5]");
        assert!(arbitrary.is_raw_color());
        assert!(arbitrary.is_arbitrary());
        assert!(c.classify("text-white").is_plain_white_or_black());
        assert_eq!(c.classify("text-sm").props, ["fontSize", "lineHeight"]);
        assert_eq!(c.classify("text-muted-foreground").props, ["color"]);
        assert_eq!(c.classify("border").props, ["strokeWidth"]);
        assert_eq!(c.classify("border-input").props, ["stroke"]);
        assert!(!c.classify("bg-blurple-600").is_known());
    }

    #[test]
    fn reads_spacing_and_layout() {
        let c = classes();
        let p = c.classify("p-[18px]");
        assert!(p.is_arbitrary());
        assert_eq!(p.px(), Some(18.0));
        assert_eq!(p.prefix(), "p");
        assert_eq!(c.classify("hover:bg-blue-600/90").prefix(), "bg");
        assert_eq!(c.classify("border-x-slate-200").prefix(), "border-x");
        assert_eq!(p.props.len(), 4);
        assert_eq!(c.classify("px-4").px(), Some(16.0));
        assert_eq!(c.classify("gap-1.5").px(), Some(6.0));
        assert_eq!(c.classify("gap-x-2").props, ["columnGap"]);
        let full = c.classify("w-full");
        assert_eq!(full.group, ClassGroup::Layout);
        assert_eq!(full.props, ["widthMode"]);
        assert_eq!(c.classify("md:w-1/2").breakpoint(), Some("md"));
        assert_eq!(c.classify("w-64").group, ClassGroup::Style);
        assert_eq!(c.classify("rounded-full").px(), Some(9999.0));
        assert_eq!(c.classify("-mt-2").group, ClassGroup::Layout);
        assert_eq!(c.classify("self-end").group, ClassGroup::Layout);
        assert!(!c.classify("p-banana").is_known());
    }

    #[test]
    fn knows_every_class_in_the_starter_button() {
        let c = classes();
        let strings = [
            "inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50",
            "bg-primary text-primary-foreground hover:bg-primary/90",
            "bg-secondary text-secondary-foreground hover:bg-secondary/80",
            "border bg-background hover:bg-accent hover:text-accent-foreground",
            "bg-destructive text-white hover:bg-destructive/90",
            "h-8 gap-1.5 px-3 h-9 py-2 h-10 px-6 size-9",
            "focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-4 has-[>svg]:px-3 shrink-0",
        ];
        for string in strings {
            for class in split_classes(string) {
                assert!(c.classify(class).is_known(), "{class} should be known");
            }
        }
    }
}
