// The live cursor overlay, mounted over the canvas. Each actor with a real
// position gets a cursor that glides to its target; labels of actors close
// together stack instead of overlapping; keyboard focus moves between them.

import type { ActorId, PageId } from "@delight/protocol";
import { useCallback, useEffect, useReducer, useRef } from "react";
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

/** About two seconds of frames spent looking for a node not drawn yet. */
const MAX_PENDING_LOOKS = 120;

interface VisibleCursor {
  entry: PresenceEntry;
  target: Point;
  key: string;
  pending: boolean;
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
  const [, refresh] = useReducer((count: number) => count + 1, 0);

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
      visible.push({
        entry,
        target: resolved.point,
        key: resolved.key,
        pending: resolved.pending,
      });
    }
  }

  // A cursor waiting on its artboard for a node that is not drawn yet looks
  // again every frame, so it sets off the moment the node is laid out. It
  // stops looking after a while (a node on an artboard that is off screen
  // may never be drawn) and starts again when presence or the camera moves.
  const waiting = visible.some((cursor) => cursor.pending);
  const looks = useRef({ entries, transform, count: 0 });
  if (
    looks.current.entries !== entries ||
    looks.current.transform !== transform
  ) {
    looks.current = { entries, transform, count: 0 };
  }
  useEffect(() => {
    if (!waiting || looks.current.count >= MAX_PENDING_LOOKS) {
      return;
    }
    const handle = scheduler.requestFrame(() => {
      looks.current.count += 1;
      refresh();
    });
    return () => scheduler.cancelFrame(handle);
  });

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
      {visible.map(({ entry, target, key, pending }) => (
        <PresenceCursor
          entry={entry}
          key={entry.state.actor.id}
          labelOffset={offsets.get(entry.state.actor.id) ?? 0}
          onActivate={onActivateActor}
          onLand={onLand}
          pending={pending}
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
