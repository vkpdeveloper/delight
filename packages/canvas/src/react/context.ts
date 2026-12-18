import { createContext, type ReactNode, useContext } from "react";
import type { CanvasEngine } from "../engine";
import type { ArtboardReveal } from "../reveal";
import type { CanvasNode } from "../types";

/**
 * Renders the inside of a linked component instance. Return `undefined` to
 * fall back to the instance's own children.
 */
export type RenderInstance = (node: CanvasNode) => ReactNode | undefined;

export const EngineContext = createContext<CanvasEngine | null>(null);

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
