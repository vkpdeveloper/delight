// Delight's Tailwind mapping: classes to layer properties and back, read
// against a theme built from Tailwind's defaults and a project's variables.
// The same golden cases in crates/tailwind/fixtures/cases.json run against
// this package and the `delight-tailwind` crate.

export {
  applyClass,
  type ClassInfo,
  type ClassKind,
  classesToProps,
  classify,
  classifyAll,
  classToProps,
  type PropMap,
  TailwindError,
} from "./classes";
export { paletteColor, paletteName } from "./palette";
export {
  type ClassesResult,
  type ClassMatch,
  propsToClasses,
  propToClass,
  sameValue,
  type Unresolved,
} from "./reverse";
export {
  DEFAULT_SPACING_PX,
  entryPropValue,
  type Namespace,
  Theme,
  type ThemeEntry,
  type ThemeVariable,
} from "./theme";
