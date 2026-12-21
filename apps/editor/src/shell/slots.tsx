import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
} from "react";
import type { CanvasSlotProps } from "@/shell/canvas-contract";
import type { ShellLayout } from "@/shell/layout";

/**
 * The slot registry: the places in the shell that features fill.
 *
 * The shell holds no document data. A feature brings its own data and
 * mounts into one of these slots, so it never edits a shell file: the app
 * passes the features to `EditorShell` as `slots`. Any slot left empty
 * shows the shell's stand-in, which keeps the editor whole while the
 * features are still being built.
 */

/**
 * Where a panel renders. The same panel can show in a side island and in
 * the phone's bottom sheet, so a panel that builds element ids should
 * include `place` in them to keep them unique.
 */
export type SlotPlace = "island" | "sheet";

export interface PanelSlotProps {
  place: SlotPlace;
}

export interface PresenceSlotProps {
  className?: string;
}

/**
 * Version history. What fills it draws its own sheet, and any view it
 * opens over the canvas, while `open` is true. On a phone the stand-in
 * sheet rises from the bottom edge; `layout` lets a feature do the same.
 */
export interface HistorySlotProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  layout: ShellLayout;
}

/** Every slot, with the props the shell passes to what fills it. */
export interface ShellSlotProps {
  /** The canvas in the middle of the window. */
  canvas: CanvasSlotProps;
  /** Pages and layers, in the left island and the bottom sheet. */
  layers: PanelSlotProps;
  /** Components and tokens, in the left island. */
  library: PanelSlotProps;
  /** Images and fonts, in the left island. */
  assets: PanelSlotProps;
  /** The inspector for the selection, in the right island and the sheet. */
  inspector: PanelSlotProps;
  /** What layers do when people use them, and flows, in the right island. */
  prototype: PanelSlotProps;
  /** Who changed what, in the right island and the sheet. */
  activity: PanelSlotProps;
  /** Issues on demand, in the right island and the sheet. */
  issues: PanelSlotProps;
  /** Who is here, in the inspector header and the narrow top bar. */
  presence: PresenceSlotProps;
  /** Version history, compare and restore, opened from the menus. */
  history: HistorySlotProps;
}

export type ShellSlotName = keyof ShellSlotProps;

/**
 * What fills each slot. Pass one object that doesn't change between
 * renders, such as a module constant, so the shell doesn't redraw every
 * slot when the app redraws.
 */
export type ShellSlots = {
  readonly [K in ShellSlotName]?: ComponentType<ShellSlotProps[K]>;
};

const NO_SLOTS: ShellSlots = {};

const SlotsContext = createContext<ShellSlots>(NO_SLOTS);

export function ShellSlotsProvider({
  slots = NO_SLOTS,
  children,
}: {
  slots?: ShellSlots;
  children: ReactNode;
}) {
  return (
    <SlotsContext.Provider value={slots}>{children}</SlotsContext.Provider>
  );
}

/** The feature registered for a slot, or undefined when the slot is empty. */
export function useSlot<K extends ShellSlotName>(name: K): ShellSlots[K] {
  return useContext(SlotsContext)[name];
}
