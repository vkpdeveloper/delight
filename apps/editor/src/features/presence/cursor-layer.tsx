// The live cursor overlay, mounted over the canvas. Each actor with a real
// position gets a cursor that glides to its target; labels of actors close
// together stack instead of overlapping; keyboard focus moves between them.

import type { ActorId, PageId } from "@delight/protocol";
import { useCallback } from "react";
import { cn } from "@/lib/utils";
import { resolveCursorTarget, toScreen } from "./cursor-target";
import { estimateLabelSize, LABEL_OFFSET, stackLabels } from "./labels";
import { useReducedMotion } from "./motion";
import { PresenceCursor } from "./presence-cursor";
import { browserScheduler } from "./scheduler";
import type {
  CanvasTransform,
  FrameScheduler,
  Point,
  PresenceEntry,
  PresenceStore,
  ResolveArtboardBox,
  ResolveNodeBox,
} from "./types";
import { usePresenceEntries } from "./use-presence";

export interface CursorLayerProps {
  store: PresenceStore;
  resolveNodeBox: ResolveNodeBox;
  resolveArtboardBox: ResolveArtboardBox;
  transform: CanvasTransform;
  /** The person using this editor; their own cursor is not drawn. */
  selfActorId?: ActorId;
  /** Only actors on this page are drawn. */
  pageId?: PageId;
  /** Forces reduced motion on or off; defaults to the system setting. */
  reducedMotion?: boolean;
  scheduler?: FrameScheduler;
  /** A cursor's label was clicked or activated from the keyboard. */
  onActivateActor?: (actorId: ActorId) => void;
  className?: string;
}

interface VisibleCursor {
  entry: PresenceEntry;
  target: Point;
  key: string;
}

export function CursorLayer({
  store,
  resolveNodeBox,
  resolveArtboardBox,
  transform,
  selfActorId,
  pageId,
  reducedMotion,
  scheduler = browserScheduler,
  onActivateActor,
  className,
}: CursorLayerProps) {
  const entries = usePresenceEntries(store);
  const reduced = useReducedMotion(reducedMotion);
  const onLand = useCallback(
    (actorId: ActorId) => store.cursorLanded(actorId),
    [store],
  );

  const visible: VisibleCursor[] = [];
  for (const entry of entries) {
    const { state } = entry;
    if (state.actor.id === selfActorId || state.cursor === undefined) {
      continue;
    }
    if (
      pageId !== undefined &&
      state.pageId !== undefined &&
      state.pageId !== pageId
    ) {
      continue;
    }
    const resolved = resolveCursorTarget(
      state.cursor,
      resolveNodeBox,
      resolveArtboardBox,
    );
    if (resolved !== undefined) {
      visible.push({ entry, target: resolved.point, key: resolved.key });
    }
  }

  const offsets = stackLabels(
    visible.map(({ entry, target }) => {
      const screen = toScreen(target, transform);
      const size = estimateLabelSize(entry.state);
      return {
        id: entry.state.actor.id,
        x: screen.x + LABEL_OFFSET.x,
        y: screen.y + LABEL_OFFSET.y,
        width: size.width,
        height: size.height,
      };
    }),
  );

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-0 overflow-hidden",
        className,
      )}
      data-presence-layer="cursors"
    >
      {visible.map(({ entry, target, key }) => (
        <PresenceCursor
          entry={entry}
          key={entry.state.actor.id}
          labelOffset={offsets.get(entry.state.actor.id) ?? 0}
          onActivate={onActivateActor}
          onLand={onLand}
          reducedMotion={reduced}
          scheduler={scheduler}
          target={target}
          targetKey={key}
          transform={transform}
        />
      ))}
    </div>
  );
}
