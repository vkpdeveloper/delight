//! Classes to properties.
//!
//! [`class_to_props`] reads one class, [`classes_to_props`] a whole class
//! string, and [`apply_class`] writes one class into a node's properties at
//! the breakpoint being edited. [`classify`] says what kind of class it is
//! for lint, without failing.

use crate::syntax::{is_breakpoint, is_state_variant, split_class};
use crate::theme::Theme;
use crate::utilities::{Mapped, Refusal, map_utility};
use delight_protocol::{ErrorCode, PropKey, PropValue, ProtocolError};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// A node's properties, by key.
pub type PropMap = BTreeMap<PropKey, PropValue>;

/// What kind of class a class is, for lint.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClassKind {
    /// A class from the theme or Tailwind's own scales: `gap-4`,
    /// `bg-primary`.
    Known,
    /// A class with an arbitrary value: `p-[18px]`.
    Arbitrary,
    /// A color from Tailwind's palette or a literal color instead of a
    /// project token: `bg-blue-600`, `bg-[#2563eb]`.
    RawColor,
    /// Not a class this theme knows.
    Unknown,
}

/// What [`classify`] reports about one class.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassInfo {
    pub class: String,
    pub kind: ClassKind,
    /// The breakpoint variant, if the class has exactly one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub breakpoint: Option<String>,
    /// Variants other than breakpoints, such as `hover`.
    pub variants: Vec<String>,
    /// The property keys the class sets, with the breakpoint prefix. Empty
    /// for a class that sets nothing, such as `mt-4`.
    pub properties: Vec<String>,
}

/// Says what kind of class `class` is and which properties it touches.
/// Never fails: a class this theme cannot read is [`ClassKind::Unknown`].
pub fn classify(class: &str, theme: &Theme) -> ClassInfo {
    let mut info = ClassInfo {
        class: class.to_owned(),
        kind: ClassKind::Unknown,
        breakpoint: None,
        variants: Vec::new(),
        properties: Vec::new(),
    };
    let Some(syntax) = split_class(class) else {
        return info;
    };
    let mut breakpoints = Vec::new();
    for variant in &syntax.variants {
        if is_breakpoint(variant) {
            breakpoints.push(variant.clone());
        } else {
            info.variants.push(variant.clone());
        }
    }
    if info.variants.iter().any(|v| !is_state_variant(v)) {
        return info;
    }
    if breakpoints.len() == 1 {
        info.breakpoint = breakpoints.pop();
    }
    let mapped = map_utility(theme, &syntax.utility, syntax.negative);
    info.kind = mapped.kind;
    let prefix = info
        .breakpoint
        .as_deref()
        .map(|bp| format!("{bp}:"))
        .unwrap_or_default();
    info.properties = mapped
        .keys
        .iter()
        .map(|key| format!("{prefix}{key}"))
        .collect();
    info
}

/// Classifies every class in a class string.
pub fn classify_all(classes: &str, theme: &Theme) -> Vec<ClassInfo> {
    classes
        .split_whitespace()
        .map(|class| classify(class, theme))
        .collect()
}

fn unknown_class(message: String) -> ProtocolError {
    ProtocolError::new(ErrorCode::UnknownClass, message)
}

/// The properties one class sets, with breakpoint prefixes on the keys.
///
/// Fails with `unknown_class` for a class the theme cannot read, a class
/// that sets no layer property (`mt-4`), a state variant (`hover:`), the
/// `!` modifier or more than one breakpoint; with `unknown_property` for a
/// breakpoint on a property that is not responsive (`md:rotate-45`); and
/// with `type_mismatch` for a variable of the wrong type
/// (`gap-(--primary)`).
pub fn class_to_props(
    class: &str,
    theme: &Theme,
) -> Result<Vec<(PropKey, PropValue)>, ProtocolError> {
    let syntax = split_class(class)
        .ok_or_else(|| unknown_class(format!("`{class}` is not a Tailwind class")))?;
    if syntax.important {
        return Err(unknown_class(format!(
            "`{class}` uses `!`, which a layer property cannot hold; drop the `!`"
        )));
    }
    let mut breakpoint = None;
    for variant in &syntax.variants {
        if is_breakpoint(variant) {
            if breakpoint.is_some() {
                return Err(unknown_class(format!(
                    "`{class}` has more than one breakpoint; use one, such as `md:`"
                )));
            }
            breakpoint = Some(variant.as_str());
        } else if is_state_variant(variant) {
            return Err(unknown_class(format!(
                "`{class}` applies only on `{variant}:`, and layer properties have no states; \
                 use a component variant instead"
            )));
        } else {
            return Err(unknown_class(format!(
                "`{class}` has the variant `{variant}:`, which is not a Tailwind variant"
            )));
        }
    }

    let Mapped { props, .. } = map_utility(theme, &syntax.utility, syntax.negative);
    let props = match props {
        Ok(props) => props,
        Err(Refusal::Unknown) => {
            return Err(unknown_class(format!(
                "`{class}` is not a class this project's theme defines"
            )));
        }
        Err(Refusal::NoProperty) => {
            return Err(unknown_class(format!(
                "`{class}` is a Tailwind class, but no layer property holds it"
            )));
        }
        Err(Refusal::Unsupported(reason)) => {
            return Err(unknown_class(format!("`{class}`: {reason}")));
        }
    };

    let mut out = Vec::with_capacity(props.len());
    for (base, value) in props {
        let key = match breakpoint {
            Some(bp) => PropKey::new(format!("{bp}:{base}")),
            None => PropKey::new(base),
        };
        let Some(spec) = key.spec() else {
            return Err(ProtocolError::new(
                ErrorCode::UnknownProperty,
                format!("`{class}` sets `{base}`, which does not change by breakpoint"),
            ));
        };
        if let PropValue::Token(token) = &value {
            let variable = theme.variable(&token.variable_id).ok_or_else(|| {
                unknown_class(format!(
                    "`{class}` names a variable the project does not have"
                ))
            })?;
            if !spec.tokens.contains(&variable.value_type) {
                return Err(ProtocolError::new(
                    ErrorCode::TypeMismatch,
                    format!(
                        "`{class}` binds `{}`, a {:?} variable, to `{base}`, which takes {:?}",
                        variable.css_name, variable.value_type, spec.tokens
                    ),
                ));
            }
        }
        out.push((key, value));
    }
    Ok(out)
}

/// The properties a class string sets. When two classes set the same key,
/// the later one wins.
pub fn classes_to_props(classes: &str, theme: &Theme) -> Result<PropMap, ProtocolError> {
    let mut props = PropMap::new();
    for class in classes.split_whitespace() {
        props.extend(class_to_props(class, theme)?);
    }
    Ok(props)
}

/// Writes one class into `props` while the breakpoint `breakpoint` is being
/// edited, and returns the keys it set. `apply_class(props, "gap-6",
/// Some("md"), theme)` sets `md:gap` and leaves `gap` alone. A class with
/// its own breakpoint must match the one being edited.
pub fn apply_class(
    props: &mut PropMap,
    class: &str,
    breakpoint: Option<&str>,
    theme: &Theme,
) -> Result<Vec<PropKey>, ProtocolError> {
    let own = split_class(class).and_then(|syntax| {
        syntax
            .variants
            .iter()
            .find(|variant| is_breakpoint(variant))
            .cloned()
    });
    let target = match (own.as_deref(), breakpoint) {
        (Some(own), Some(editing)) if own != editing => {
            return Err(unknown_class(format!(
                "`{class}` is for `{own}`, but `{editing}` is being edited"
            )));
        }
        (Some(_), _) | (None, None) => class.to_owned(),
        (None, Some(editing)) => {
            if !is_breakpoint(editing) {
                return Err(ProtocolError::new(
                    ErrorCode::InvalidRequest,
                    format!("`{editing}` is not a breakpoint"),
                ));
            }
            format!("{editing}:{class}")
        }
    };
    let set = class_to_props(&target, theme)?;
    let keys = set.iter().map(|(key, _)| key.clone()).collect();
    props.extend(set);
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value::px;

    #[test]
    fn a_class_at_a_breakpoint_sets_only_that_key() {
        let theme = Theme::default();
        let mut props = classes_to_props("gap-4", &theme).unwrap();
        apply_class(&mut props, "gap-6", Some("md"), &theme).unwrap();
        assert_eq!(props.get(&PropKey::new("gap")), Some(&px(16.0)));
        assert_eq!(props.get(&PropKey::new("md:gap")), Some(&px(24.0)));
    }

    #[test]
    fn state_variants_are_refused() {
        let theme = Theme::default();
        let error = class_to_props("hover:bg-white", &theme).unwrap_err();
        assert_eq!(error.code, ErrorCode::UnknownClass);
        assert_eq!(classify("hover:bg-white", &theme).kind, ClassKind::RawColor);
    }
}
