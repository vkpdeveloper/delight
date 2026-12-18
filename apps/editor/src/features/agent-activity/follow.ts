// Following an agent on the canvas: keep the place it is working on in view,
// and tell the host when the person moves around themselves so following can
// end there.

import type { ActorId } from "@delight/protocol";
import { useEffect, useRef } from "react";
import type { PresenceStoreController } from "@/features/presence";
import type { AgentCanvas } from "./types";

/** The node or artboard to keep in view for an actor, if any. */
export function followTarget(
  presence: Pick<PresenceStoreController, "get">,
  actorId: ActorId,
): string | undefined {
  const entry = presence.get(actorId);
  if (entry === undefined || entry.leaving) {
    return undefined;
  }
  const { cursor, artboardId } = entry.state;
  if (cursor?.kind === "node") {
    return cursor.nodeId;
  }
  return cursor?.artboardId ?? artboardId;
}

/**
 * While `actorId` is followed, pans to each new place it works on, waiting
 * for a node it is about to add until the node is on the canvas.
 */
export function followAgent(
  canvas: AgentCanvas,
  presence: Pick<PresenceStoreController, "get" | "subscribe">,
  actorId: ActorId,
): () => void {
  let shown: string | undefined;
  // A node that is in the store but not laid out yet: its artboard is in
  // view, and it is revealed again once it can be measured.
  let laying: string | undefined;
  let tries = 0;
  let frame: (() => void) | null = null;
  const reveal = (target: string) => {
    laying = undefined;
    shown = target;
    canvas.scrollIntoView([target]);
  };
  const look = () => {
    frame = null;
    if (laying === undefined) {
      return;
    }
    if (canvas.measure(laying) !== null) {
      reveal(laying);
    } else if (++tries < MAX_LAYOUT_FRAMES) {
      frame = nextFrame(look);
    }
  };
  const sync = () => {
    const target = followTarget(presence, actorId);
    if (target === undefined || target === shown || target === laying) {
      return;
    }
    if (!canvas.store.has(target)) {
      return;
    }
    if (canvas.measure(target) !== null) {
      reveal(target);
      return;
    }
    canvas.scrollIntoView([target]);
    laying = target;
    tries = 0;
    frame ??= nextFrame(look);
  };
  sync();
  const stopPresence = presence.subscribe(sync);
  const stopStore = canvas.store.onChange(sync);
  return () => {
    stopPresence();
    stopStore();
    frame?.();
  };
}

/** About a second of frames to wait for a new node's layout. */
const MAX_LAYOUT_FRAMES = 60;

/** Runs `callback` on the next frame; the result cancels it. */
function nextFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const handle = requestAnimationFrame(() => callback());
    return () => cancelAnimationFrame(handle);
  }
  const handle = setTimeout(callback, 16);
  return () => clearTimeout(handle);
}

/** Follows `actorId` while it is set; reports the person's own moves. */
export function useFollowAgent(
  canvas: AgentCanvas,
  presence: Pick<PresenceStoreController, "get" | "subscribe">,
  actorId: ActorId | null | undefined,
  onUserNavigate: (() => void) | undefined,
): void {
  const navigateRef = useRef(onUserNavigate);
  navigateRef.current = onUserNavigate;

  useEffect(() => {
    if (actorId === null || actorId === undefined) {
      return;
    }
    return followAgent(canvas, presence, actorId);
  }, [canvas, presence, actorId]);

  useEffect(() => {
    return canvas.subscribeUserNavigation(() => {
      navigateRef.current?.();
    });
  }, [canvas]);
}
