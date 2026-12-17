// The inspector feature (W1-13). The shell mounts `Inspector` in the right
// island; Wave 2 connects its inputs to the store and `onEdit` to writes.

export type {
  TailwindBridge,
  TailwindParse,
  TailwindProblem,
} from "./tailwind/bridge";
export { standInTailwind } from "./tailwind/stand-in";
export type {
  ActiveBreakpoint,
  InspectorData,
  InspectorEdit,
  InspectorProps,
} from "./types";
export { Inspector } from "./ui/inspector";
