//! Tailwind classes and Delight properties, in both directions.
//!
//! Delight stores a node's look as typed properties (`gap: 16px`,
//! `fill: token(action.primary)`). Agents and people write Tailwind classes.
//! This crate maps between the two against a [`Theme`] built from the
//! project's variables, so `bg-primary` binds the variable behind
//! `--primary` and a literal `16px` gap is written as `gap-4` only when the
//! project's spacing scale makes `gap-4` exactly 16 px.
//!
//! - [`classify`] sorts a class for lint: known, arbitrary (`p-[18px]`),
//!   raw color (`bg-blue-600`) or unknown.
//! - [`class_to_props`], [`classes_to_props`] and [`apply_class`] read
//!   classes into properties. A breakpoint variant (`md:`) sets the
//!   breakpoint key (`md:gap`) and nothing else.
//! - [`prop_to_class`] and [`props_to_classes`] write properties back as
//!   complete static class strings, never rounding a value to a nearby
//!   class.
//!
//! The TypeScript package `@delight/tailwind` implements the same mapping,
//! and both run the golden cases in `fixtures/cases.json`.

mod classes;
mod palette;
mod reverse;
mod syntax;
mod theme;
mod utilities;
mod value;

pub use classes::{
    ClassInfo, ClassKind, PropMap, apply_class, class_to_props, classes_to_props, classify,
    classify_all,
};
pub use palette::{palette_color, palette_name};
pub use reverse::{
    ClassMatch, ClassesResult, Unresolved, prop_to_class, props_to_classes, same_value,
};
pub use theme::{DEFAULT_SPACING_PX, Namespace, Theme, ThemeEntry, ThemeVariable};
