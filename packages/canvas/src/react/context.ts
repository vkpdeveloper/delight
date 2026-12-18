import { createContext, type ReactNode, useContext } from "react";
import type { CanvasEngine } from "../engine";
import type { ArtboardReveal } from "../reveal";
import type { CanvasNode } from "../types";

/**
 * Draws a linked component instance. What it returns renders in the
 * instance's own open shadow root, so the host's styles never meet the
 * editor's; `useInstanceRoot()` inside it gives that root, to attach
 * stylesheets. The instance's children stay canvas layers: each is slotted
 * by its `slot` into the matching `<slot name>` of what this returns. An
 * instance whose tag can't hold a shadow root, such as `button`, shows what
 * this returns in place of its children instead. Return `undefined` to draw
 * the instance's children as plain layers. When the drawing changes but the
 * record doesn't, call `engine.refreshDrawing([node.id])`.
 *
 * It is called again when the instance's own record changes, not when its
 * children change; children re-render themselves.
 */
export type RenderInstance = (node: CanvasNode) => ReactNode | undefined;

export const EngineContext = createContext<CanvasEngine | null>(null);

/** The shadow root an instance is drawn in. */
export const InstanceRootContext = createContext<ShadowRoot | null>(null);

/**
 * The shadow root of the instance being drawn, inside what `renderInstance`
 * returns. `null` anywhere else.
 */
export function useInstanceRoot(): ShadowRoot | null {
  return useContext(InstanceRootContext);
}

export interface ArtboardScope {
  engine: CanvasEngine;
  reveal: ArtboardReveal | null;
  renderInstance: RenderInstance | undefined;
}

export const ArtboardContext = createContext<ArtboardScope | null>(null);

/** The canvas engine of the nearest `DelightCanvas`. */
export function useCanvasEngine(): CanvasEngine {
  const engine = useContext(EngineContext);
  if (!engine) {
    throw new Error("useCanvasEngine must be used inside a DelightCanvas.");
  }
  return engine;
}

export function useArtboardScope(): ArtboardScope {
  const scope = useContext(ArtboardContext);
  if (!scope) throw new Error("Canvas nodes must render inside an artboard.");
  return scope;
}
