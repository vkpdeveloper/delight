//! The Tailwind theme a project's classes are read against.
//!
//! A theme starts from Tailwind's defaults and is extended by the project's
//! variables, the way an `@theme` block extends Tailwind v4. A variable
//! joins a theme namespace by its CSS name:
//!
//! | CSS name | Type | Classes |
//! | --- | --- | --- |
//! | `--spacing` | dimension | the step of every spacing class (`gap-4` is 4 steps) |
//! | `--spacing-<name>` | dimension | `gap-<name>`, `p-<name>`, `w-<name>` and the other spacing classes |
//! | `--radius`, `--radius-<name>` | dimension | `rounded`, `rounded-<name>` |
//! | `--shadow`, `--shadow-<name>` | shadow | `shadow`, `shadow-<name>` |
//! | `--text-<name>` | typography or dimension | `text-<name>` (a type style, or a font size) |
//! | `--font-<name>` | font family or string | `font-<name>` |
//! | `--font-weight-<name>` | font weight or number | `font-<name>` |
//! | `--leading-<name>` | number or dimension | `leading-<name>` |
//! | `--tracking-<name>` | dimension | `tracking-<name>` |
//! | `--container-<name>` | dimension | `w-<name>`, `max-w-<name>` and the other sizes |
//! | `--color-<name>` or `--<name>` | color | `bg-<name>`, `text-<name>`, `border-<name>` |
//!
//! So `--primary` gives `bg-primary` and `--button-primary-fill` gives
//! `bg-button-primary-fill`. A class from a project variable binds that
//! variable (a `token` value); a class from Tailwind's defaults gives a
//! literal. Values are resolved in the modes the theme was built for, which
//! is how a literal `16px` finds `gap-4`.

use crate::value::{color, plain, px, to_px};
use delight_protocol::{
    CollectionId, Library, ModeId, NumberValue, PropValue, Shadow, ShadowsValue, StringValue,
    TokenRef, Unit, VariableId, VariableType, VariableValue,
};
use std::collections::BTreeMap;

/// The step of the spacing scale when the project sets no `--spacing`.
pub const DEFAULT_SPACING_PX: f64 = 4.0;

/// A theme namespace: a family of named values that one set of classes
/// reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Namespace {
    Color,
    Spacing,
    Radius,
    Shadow,
    Text,
    Font,
    FontWeight,
    Leading,
    Tracking,
    Container,
}

/// One named value in a namespace.
#[derive(Clone, Debug, PartialEq)]
pub struct ThemeEntry {
    /// The project variable behind the entry, when it comes from the
    /// project rather than Tailwind's defaults.
    pub token: Option<VariableId>,
    /// The literal the entry resolves to in the theme's modes. Absent for a
    /// typography token, or a token that does not resolve.
    pub value: Option<PropValue>,
    /// For Tailwind's default text sizes, the line height each size sets.
    pub line_height: Option<PropValue>,
    /// Whether the entry is a typography token (`text-<name>` sets
    /// `textStyle`).
    pub typography: bool,
    /// Whether a literal property value may be written as this class. Off
    /// for Tailwind defaults that only repeat another name, such as bare
    /// `rounded` (the same as `rounded-sm`) and the container sizes (the same
    /// as spacing steps).
    pub matchable: bool,
}

impl ThemeEntry {
    fn literal(value: PropValue) -> Self {
        Self {
            token: None,
            value: Some(value),
            line_height: None,
            typography: false,
            matchable: true,
        }
    }

    fn hidden(value: PropValue) -> Self {
        Self {
            matchable: false,
            ..Self::literal(value)
        }
    }

    /// The property value a class for this entry sets: a binding for a
    /// project token, otherwise the literal.
    pub fn prop_value(&self) -> Option<PropValue> {
        match &self.token {
            Some(id) => Some(PropValue::Token(TokenRef {
                variable_id: id.clone(),
            })),
            None => self.value.clone(),
        }
    }
}

/// A project variable as the theme sees it.
#[derive(Clone, Debug, PartialEq)]
pub struct ThemeVariable {
    pub css_name: String,
    pub value_type: VariableType,
    /// The literal value in the theme's modes, following aliases.
    pub resolved: Option<PropValue>,
}

/// Tailwind's defaults extended by a project's variables, resolved in one
/// set of modes.
#[derive(Clone, Debug, PartialEq)]
pub struct Theme {
    spacing: f64,
    namespaces: BTreeMap<Namespace, BTreeMap<String, ThemeEntry>>,
    variables: BTreeMap<VariableId, ThemeVariable>,
    by_css_name: BTreeMap<String, VariableId>,
}

impl Default for Theme {
    fn default() -> Self {
        Self::tailwind_default()
    }
}

fn shadow(x: f64, y: f64, blur: f64, spread: f64, color: &str) -> Shadow {
    Shadow {
        x,
        y,
        blur,
        spread,
        color: color.to_owned(),
        color_token: None,
        inset: false,
    }
}

fn shadows(list: Vec<Shadow>) -> PropValue {
    PropValue::Shadows(ShadowsValue { value: list })
}

fn string(value: &str) -> PropValue {
    PropValue::String(StringValue {
        value: value.to_owned(),
    })
}

fn em(value: f64) -> PropValue {
    PropValue::Number(NumberValue {
        value,
        unit: Unit::Em,
    })
}

/// Tailwind's default `shadow-sm`, which bare `shadow` repeats.
fn shadow_sm() -> Vec<Shadow> {
    vec![
        shadow(0.0, 1.0, 3.0, 0.0, "#0000001a"),
        shadow(0.0, 1.0, 2.0, -1.0, "#0000001a"),
    ]
}

/// Whether a theme name can follow a class root.
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
}

impl Theme {
    /// Tailwind's defaults with no project variables: a 4 px spacing step,
    /// the default radius, shadow, type, weight, leading, tracking and
    /// container scales. Palette colors such as `blue-600` are recognized
    /// separately as raw colors.
    pub fn tailwind_default() -> Self {
        let mut namespaces: BTreeMap<Namespace, BTreeMap<String, ThemeEntry>> = BTreeMap::new();
        let mut put = |ns: Namespace, name: &str, entry: ThemeEntry| {
            namespaces
                .entry(ns)
                .or_default()
                .insert(name.to_owned(), entry);
        };

        put(
            Namespace::Color,
            "transparent",
            ThemeEntry::literal(color("#00000000")),
        );

        put(Namespace::Radius, "", ThemeEntry::hidden(px(4.0)));
        for (name, value) in [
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
        ] {
            put(Namespace::Radius, name, ThemeEntry::literal(px(value)));
        }

        put(
            Namespace::Shadow,
            "",
            ThemeEntry::hidden(shadows(shadow_sm())),
        );
        let defaults = [
            ("none", vec![]),
            ("2xs", vec![shadow(0.0, 1.0, 0.0, 0.0, "#0000000d")]),
            ("xs", vec![shadow(0.0, 1.0, 2.0, 0.0, "#0000000d")]),
            ("sm", shadow_sm()),
            (
                "md",
                vec![
                    shadow(0.0, 4.0, 6.0, -1.0, "#0000001a"),
                    shadow(0.0, 2.0, 4.0, -2.0, "#0000001a"),
                ],
            ),
            (
                "lg",
                vec![
                    shadow(0.0, 10.0, 15.0, -3.0, "#0000001a"),
                    shadow(0.0, 4.0, 6.0, -4.0, "#0000001a"),
                ],
            ),
            (
                "xl",
                vec![
                    shadow(0.0, 20.0, 25.0, -5.0, "#0000001a"),
                    shadow(0.0, 8.0, 10.0, -6.0, "#0000001a"),
                ],
            ),
            ("2xl", vec![shadow(0.0, 25.0, 50.0, -12.0, "#00000040")]),
        ];
        for (name, list) in defaults {
            put(Namespace::Shadow, name, ThemeEntry::literal(shadows(list)));
        }

        for (name, size, line_height) in [
            ("xs", 12.0, px(16.0)),
            ("sm", 14.0, px(20.0)),
            ("base", 16.0, px(24.0)),
            ("lg", 18.0, px(28.0)),
            ("xl", 20.0, px(28.0)),
            ("2xl", 24.0, px(32.0)),
            ("3xl", 30.0, px(36.0)),
            ("4xl", 36.0, px(40.0)),
            ("5xl", 48.0, plain(1.0)),
            ("6xl", 60.0, plain(1.0)),
            ("7xl", 72.0, plain(1.0)),
            ("8xl", 96.0, plain(1.0)),
            ("9xl", 128.0, plain(1.0)),
        ] {
            let entry = ThemeEntry {
                line_height: Some(line_height),
                ..ThemeEntry::literal(px(size))
            };
            put(Namespace::Text, name, entry);
        }

        for (name, family) in [
            (
                "sans",
                "ui-sans-serif, system-ui, sans-serif, \"Apple Color Emoji\", \"Segoe UI Emoji\", \"Segoe UI Symbol\", \"Noto Color Emoji\"",
            ),
            (
                "serif",
                "ui-serif, Georgia, Cambria, \"Times New Roman\", Times, serif",
            ),
            (
                "mono",
                "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, \"Liberation Mono\", \"Courier New\", monospace",
            ),
        ] {
            put(Namespace::Font, name, ThemeEntry::literal(string(family)));
        }

        for (name, weight) in [
            ("thin", 100.0),
            ("extralight", 200.0),
            ("light", 300.0),
            ("normal", 400.0),
            ("medium", 500.0),
            ("semibold", 600.0),
            ("bold", 700.0),
            ("extrabold", 800.0),
            ("black", 900.0),
        ] {
            put(
                Namespace::FontWeight,
                name,
                ThemeEntry::literal(plain(weight)),
            );
        }

        for (name, value) in [
            ("none", 1.0),
            ("tight", 1.25),
            ("snug", 1.375),
            ("normal", 1.5),
            ("relaxed", 1.625),
            ("loose", 2.0),
        ] {
            put(Namespace::Leading, name, ThemeEntry::literal(plain(value)));
        }

        for (name, value) in [
            ("tighter", -0.05),
            ("tight", -0.025),
            ("normal", 0.0),
            ("wide", 0.025),
            ("wider", 0.05),
            ("widest", 0.1),
        ] {
            put(Namespace::Tracking, name, ThemeEntry::literal(em(value)));
        }

        for (name, rem) in [
            ("3xs", 16.0),
            ("2xs", 18.0),
            ("xs", 20.0),
            ("sm", 24.0),
            ("md", 28.0),
            ("lg", 32.0),
            ("xl", 36.0),
            ("2xl", 42.0),
            ("3xl", 48.0),
            ("4xl", 56.0),
            ("5xl", 64.0),
            ("6xl", 72.0),
            ("7xl", 80.0),
        ] {
            put(
                Namespace::Container,
                name,
                ThemeEntry::hidden(px(rem * 16.0)),
            );
        }

        Self {
            spacing: DEFAULT_SPACING_PX,
            namespaces,
            variables: BTreeMap::new(),
            by_css_name: BTreeMap::new(),
        }
    }

    /// Tailwind's defaults extended by the project's variables, resolved in
    /// the given modes. A collection missing from `modes` uses its default
    /// mode, as an artboard does.
    pub fn from_library(library: &Library, modes: &BTreeMap<CollectionId, ModeId>) -> Self {
        let mut theme = Self::tailwind_default();
        for variable in &library.variables {
            let resolved = resolve(library, modes, &variable.id, 0);
            theme
                .by_css_name
                .entry(variable.css_name.clone())
                .or_insert_with(|| variable.id.clone());
            theme.variables.insert(
                variable.id.clone(),
                ThemeVariable {
                    css_name: variable.css_name.clone(),
                    value_type: variable.value_type,
                    resolved,
                },
            );
        }

        let spacing = theme
            .variable_by_css_name("--spacing")
            .filter(|(_, v)| v.value_type == VariableType::Dimension)
            .and_then(|(_, v)| match &v.resolved {
                Some(PropValue::Number(n)) => to_px(n),
                _ => None,
            })
            .filter(|step| *step > 0.0);
        if let Some(spacing) = spacing {
            theme.spacing = spacing;
        }

        // Plain color names first, so `--color-<name>` wins a clash.
        for pass in 0..2 {
            for variable in &library.variables {
                let Some(info) = theme.variables.get(&variable.id).cloned() else {
                    continue;
                };
                if let Some((ns, name)) = placement(&info.css_name, info.value_type, pass) {
                    let entry = ThemeEntry {
                        token: Some(variable.id.clone()),
                        value: info.resolved.clone(),
                        line_height: None,
                        typography: info.value_type == VariableType::Typography,
                        matchable: true,
                    };
                    theme.namespaces.entry(ns).or_default().insert(name, entry);
                }
            }
        }
        theme
    }

    /// Pixels per spacing step: `gap-4` is four steps.
    pub fn spacing_px(&self) -> f64 {
        self.spacing
    }

    /// The entry for `name` in a namespace (`""` for a bare class such as
    /// `rounded`).
    pub fn entry(&self, ns: Namespace, name: &str) -> Option<&ThemeEntry> {
        self.namespaces.get(&ns)?.get(name)
    }

    /// Every entry in a namespace, by name.
    pub fn entries(&self, ns: Namespace) -> impl Iterator<Item = (&str, &ThemeEntry)> {
        self.namespaces
            .get(&ns)
            .into_iter()
            .flat_map(|entries| entries.iter().map(|(name, entry)| (name.as_str(), entry)))
    }

    /// A project variable by ID.
    pub fn variable(&self, id: &VariableId) -> Option<&ThemeVariable> {
        self.variables.get(id)
    }

    /// A project variable by CSS name, such as `--primary`.
    pub fn variable_by_css_name(&self, css_name: &str) -> Option<(&VariableId, &ThemeVariable)> {
        let id = self.by_css_name.get(css_name)?;
        Some((id, self.variables.get(id)?))
    }

    /// The name under which a variable appears in a namespace, if its CSS
    /// name places it there.
    pub fn token_name(&self, ns: Namespace, id: &VariableId) -> Option<&str> {
        self.entries(ns)
            .find(|(_, entry)| entry.token.as_ref() == Some(id))
            .map(|(name, _)| name)
    }
}

/// Where a variable's CSS name places it: a namespace and a class name.
/// `pass` 0 places everything but `--color-*`; pass 1 places only those.
fn placement(css_name: &str, value_type: VariableType, pass: u8) -> Option<(Namespace, String)> {
    let name = css_name.strip_prefix("--")?;
    let named = |prefix: &str, ns: Namespace| {
        name.strip_prefix(prefix)
            .filter(|rest| valid_name(rest))
            .map(|rest| (ns, rest.to_owned()))
    };
    if value_type == VariableType::Color {
        return match (pass, name.strip_prefix("color-")) {
            (1, Some(rest)) if valid_name(rest) => Some((Namespace::Color, rest.to_owned())),
            (0, None) if valid_name(name) => Some((Namespace::Color, name.to_owned())),
            _ => None,
        };
    }
    if pass != 0 {
        return None;
    }
    match value_type {
        VariableType::Dimension => match name {
            "radius" => Some((Namespace::Radius, String::new())),
            _ => named("spacing-", Namespace::Spacing)
                .or_else(|| named("radius-", Namespace::Radius))
                .or_else(|| named("text-", Namespace::Text))
                .or_else(|| named("leading-", Namespace::Leading))
                .or_else(|| named("tracking-", Namespace::Tracking))
                .or_else(|| named("container-", Namespace::Container)),
        },
        VariableType::Number => named("leading-", Namespace::Leading)
            .or_else(|| named("font-weight-", Namespace::FontWeight)),
        VariableType::FontWeight => named("font-weight-", Namespace::FontWeight),
        VariableType::FontFamily | VariableType::String => {
            if name.starts_with("font-weight-") {
                None
            } else {
                named("font-", Namespace::Font)
            }
        }
        VariableType::Typography => named("text-", Namespace::Text),
        VariableType::Shadow => match name {
            "shadow" => Some((Namespace::Shadow, String::new())),
            _ => named("shadow-", Namespace::Shadow),
        },
        VariableType::Color | VariableType::Boolean => None,
    }
}

/// A variable's literal value in the given modes, following aliases.
fn resolve(
    library: &Library,
    modes: &BTreeMap<CollectionId, ModeId>,
    id: &VariableId,
    depth: u8,
) -> Option<PropValue> {
    if depth > 16 {
        return None;
    }
    let variable = library.variables.iter().find(|v| &v.id == id)?;
    let collection = library
        .collections
        .iter()
        .find(|c| c.id == variable.collection_id);
    let value = match collection {
        Some(collection) => {
            let mode = modes
                .get(&collection.id)
                .unwrap_or(&collection.default_mode_id);
            variable.values.get(mode)?
        }
        None => variable.values.values().next()?,
    };
    match value {
        VariableValue::Alias(target) => resolve(library, modes, &target.variable_id, depth + 1),
        VariableValue::Color(c) => Some(PropValue::Color(c.clone())),
        VariableValue::Dimension(n) | VariableValue::Number(n) | VariableValue::FontWeight(n) => {
            Some(PropValue::Number(n.clone()))
        }
        VariableValue::String(s) | VariableValue::FontFamily(s) => {
            Some(PropValue::String(s.clone()))
        }
        VariableValue::Boolean(b) => Some(PropValue::Bool(b.clone())),
        VariableValue::Shadow(s) => Some(PropValue::Shadows(s.clone())),
        VariableValue::Typography(_) => None,
    }
}
