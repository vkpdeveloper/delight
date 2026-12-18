// Follow agent: keeps one agent's work in view. Any manual pan, zoom or
// selection ends following at once, and nothing else ever moves the
// person's viewport.

import type { ActorId, PresenceState } from "@delight/protocol";
import { useSyncExternalStore } from "react";
import type {
  Box,
  PresenceStore,
  ResolveArtboardBox,
  ResolveNodeBox,
} from "./types";

export type ManualViewportInput = "pan" | "zoom" | "select";

export interface FollowControllerOptions {
  store: PresenceStore;
  /** The box to keep in view for a followed actor, in canvas space. */
  locate: (state: PresenceState) => Box | undefined;
  /** Brings `box` into view. The only way following moves the viewport. */
  reveal: (box: Box) => void;
}

export interface FollowController {
  following(): ActorId | undefined;
  follow(actorId: ActorId): void;
  stop(): void;
  /** The person panned, zoomed or selected: following ends. */
  endOnManualInput(input: ManualViewportInput): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/** Locates an actor's cursor node, else its cursor's or current artboard. */
export function createFollowLocator(
  resolveNodeBox: ResolveNodeBox,
  resolveArtboardBox: ResolveArtboardBox,
): (state: PresenceState) => Box | undefined {
  return (state) => {
    const cursor = state.cursor;
    if (cursor?.kind === "node") {
      const node = resolveNodeBox(cursor.artboardId, cursor.nodeId);
      if (node !== undefined) {
        return node;
      }
    }
    const artboardId = cursor?.artboardId ?? state.artboardId;
    return artboardId === undefined
      ? undefined
      : resolveArtboardBox(artboardId);
  };
}

function targetKey(state: PresenceState): string {
  const cursor = state.cursor;
  if (cursor === undefined) {
    return `artboard:${state.artboardId ?? ""}`;
  }
  return cursor.kind === "node"
    ? `node:${cursor.artboardId}:${cursor.nodeId}`
    : `point:${cursor.artboardId}:${cursor.x}:${cursor.y}`;
}

export function createFollowController(
  options: FollowControllerOptions,
): FollowController {
  const { store, locate, reveal } = options;
  const listeners = new Set<() => void>();
  let followingId: ActorId | undefined;
  let lastKey: string | undefined;

  function emit(): void {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function stop(): void {
    if (followingId === undefined) {
      return;
    }
    followingId = undefined;
    lastKey = undefined;
    emit();
  }

  function sync(): void {
    if (followingId === undefined) {
      return;
    }
    const id = followingId;
    const entry = store.getEntries().find((item) => item.state.actor.id === id);
    if (entry === undefined || entry.leaving) {
      stop();
      return;
    }
    const key = targetKey(entry.state);
    if (key === lastKey) {
      return;
    }
    const box = locate(entry.state);
    if (box !== undefined) {
      lastKey = key;
      reveal(box);
    }
  }

  const unsubscribe = store.subscribe(sync);

  return {
    following: () => followingId,
    follow(actorId) {
      if (followingId === actorId) {
        return;
      }
      followingId = actorId;
      lastKey = undefined;
      emit();
      sync();
    },
    stop,
    endOnManualInput() {
      stop();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      unsubscribe();
      listeners.clear();
      followingId = undefined;
    },
  };
}

/** The actor being followed, for components. */
export function useFollowing(
  controller: FollowController,
): ActorId | undefined {
  return useSyncExternalStore(
    controller.subscribe,
    controller.following,
    controller.following,
  );
}
