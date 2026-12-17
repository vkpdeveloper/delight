import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Camera } from "../camera";
import type { CanvasEngine, CanvasStats } from "../engine";
import type { CanvasMode, NodeId } from "../types";

/** The selected node ids. Re-renders only when the selection changes. */
export function useCanvasSelection(engine: CanvasEngine): readonly NodeId[] {
  return useSyncExternalStore(
    engine.subscribeSelection,
    engine.getSelection,
    engine.getSelection,
  );
}

/**
 * The camera, for chrome such as the zoom percentage in the tool dock. Pan
 * and zoom never go through React; this only notifies once per frame while
 * the camera moves.
 */
export function useCanvasCamera(engine: CanvasEngine): Camera {
  return useSyncExternalStore(
    engine.subscribeCamera,
    engine.getCamera,
    engine.getCamera,
  );
}

/** The zoom level, rounded to whole percent so it re-renders less. */
export function useCanvasZoomPercent(engine: CanvasEngine): number {
  const read = useCallback(
    () => Math.round(engine.getCamera().zoom * 100),
    [engine],
  );
  return useSyncExternalStore(engine.subscribeCamera, read, read);
}

export function useCanvasMode(engine: CanvasEngine): CanvasMode {
  return useSyncExternalStore(
    engine.subscribeMode,
    engine.getMode,
    engine.getMode,
  );
}

/** The agent the viewport is following, if any. */
export function useCanvasFollowing(engine: CanvasEngine): string | null {
  return useSyncExternalStore(
    engine.subscribeFollow,
    engine.getFollowing,
    engine.getFollowing,
  );
}

/** Frame and mounting numbers, read every `intervalMs`. For dev panels. */
export function useCanvasStats(
  engine: CanvasEngine,
  intervalMs = 500,
): CanvasStats {
  const [stats, setStats] = useState(() => engine.getStats());
  useEffect(() => {
    const id = setInterval(() => setStats(engine.getStats()), intervalMs);
    return () => clearInterval(id);
  }, [engine, intervalMs]);
  return stats;
}
