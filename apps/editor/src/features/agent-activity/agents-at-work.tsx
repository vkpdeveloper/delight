// Agents at work on the canvas: each agent's cursor glides to where it writes
// with its two-word name and client mark under it, the tags on the artboards
// it works on, and the canvas's own motion for the layers it adds, moves and
// removes. The overlay is the only part that redraws when the camera moves.

import type { ActorId, PageId } from "@delight/protocol";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  ArtboardActivityLayer,
  type Box,
  type CanvasTransform,
  CursorLayer,
  type FrameScheduler,
  type PresenceStoreController,
} from "@/features/presence";
import { useFollowAgent } from "./follow";
import type { AgentCanvas } from "./types";

export interface AgentsAtWorkProps {
  canvas: AgentCanvas;
  presence: PresenceStoreController;
  /** Only actors on this page are drawn. */
  pageId?: PageId;
  /** The person using this editor; their own cursor is not drawn. */
  selfActorId?: ActorId;
  /** The agent being followed, if any. */
  followActorId?: ActorId | null;
  /** False turns agent motion off; otherwise the system setting decides. */
  agentMotion?: boolean;
  /** The person panned, zoomed or selected on the canvas themselves. */
  onUserNavigate?: () => void;
  /** A cursor or tag was clicked: follow that agent. */
  onActivateActor?: (actorId: ActorId) => void;
  scheduler?: FrameScheduler;
}

export function AgentsAtWork({
  canvas,
  presence,
  pageId,
  selfActorId,
  followActorId,
  agentMotion,
  onUserNavigate,
  onActivateActor,
  scheduler,
}: AgentsAtWorkProps) {
  const camera = useSyncExternalStore(
    canvas.subscribeCamera,
    canvas.getCamera,
    canvas.getCamera,
  );
  const transform = useMemo<CanvasTransform>(
    () => ({ x: camera.x, y: camera.y, scale: camera.zoom }),
    [camera.x, camera.y, camera.zoom],
  );

  // Only a drawn node counts, so a cursor heading for a layer that is not
  // on the canvas yet waits on its artboard instead of landing there.
  const resolveNodeBox = useCallback(
    (_artboardId: string, nodeId: string): Box | undefined =>
      canvas.measure(nodeId) ?? undefined,
    [canvas],
  );
  const resolveArtboardBox = useCallback(
    (artboardId: string): Box | undefined => canvas.displayFrame(artboardId),
    [canvas],
  );

  // A write that adds the node an agent's cursor is heading for is laid out
  // at once, hidden, and fades in when the cursor gets there. Only on an
  // artboard that is drawn: a new artboard, or one off screen, takes the
  // write the usual way.
  useEffect(() => {
    presence.setArrivalGate({
      isDrawn: (artboardId, nodeId) =>
        canvas.isDrawn(nodeId) || !canvas.isDrawn(artboardId),
      hold: (actorId, maxMs) => canvas.holdArrivals(actorId, maxMs),
    });
    return () => presence.setArrivalGate(null);
  }, [canvas, presence]);

  useFollowAgent(canvas, presence, followActorId, onUserNavigate);

  const reducedMotion = agentMotion === false ? true : undefined;

  return (
    <div
      data-agents-at-work=""
      data-presence-ui=""
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
    >
      <ArtboardActivityLayer
        onActivateActor={onActivateActor}
        pageId={pageId}
        resolveArtboardBox={resolveArtboardBox}
        selfActorId={selfActorId}
        store={presence}
        transform={transform}
      />
      <CursorLayer
        onActivateActor={onActivateActor}
        pageId={pageId}
        reducedMotion={reducedMotion}
        resolveArtboardBox={resolveArtboardBox}
        resolveNodeBox={resolveNodeBox}
        scheduler={scheduler}
        selfActorId={selfActorId}
        store={presence}
        transform={transform}
      />
    </div>
  );
}
