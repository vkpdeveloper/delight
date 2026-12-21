// The prototype player as a hook: the state machine in player.ts, kept in a
// ref so event handlers always act on the newest state, and the screens it
// is about to need asked for ahead of time.

import type {
  Action,
  Artboard,
  ArtboardId,
  Library,
  Node,
  NodeId,
  Transition,
} from "@delight/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { targetScreen } from "./model";
import {
  applyUndo,
  back,
  closeOverlay,
  dismissNotice,
  goTo,
  type PlayerContext,
  type PlayerState,
  type RunFrom,
  type RunResult,
  restart,
  runAction,
  showingVisits,
  startPlayer,
  type Undo,
} from "./player";

/**
 * Where a player reads the project. The live editor reads its session; a
 * test or the stand-in reads plain data.
 */
export interface PrototypeSource {
  library: Library;
  artboard(id: ArtboardId): Artboard | undefined;
  /**
   * A screen's layers, or undefined while they are still on their way. The
   * same array comes back until they change, so screens redraw only then.
   */
  nodes(id: ArtboardId): readonly Node[] | undefined;
  /** A layer from any screen whose layers have arrived. */
  node(id: NodeId): Node | undefined;
  /** Asks for screens' layers before they show. */
  load?(ids: readonly ArtboardId[]): void;
}

/** A running prototype. Its methods never change identity. */
export interface PrototypePlayer {
  state: PlayerState;
  /** The newest state, for event handlers that outlive a render. */
  getState(): PlayerState;
  run(action: Action, from: RunFrom): RunResult;
  undo(undo: Undo): void;
  back(): void;
  closeOverlay(): void;
  restart(): void;
  goTo(
    artboardId: ArtboardId,
    options?: {
      transition?: Transition;
      reverse?: boolean;
      keepStart?: boolean;
    },
  ): void;
  dismissNotice(): void;
}

/** Plays a prototype from `start`; a new `start` starts again there. */
export function usePrototypePlayer(
  source: PrototypeSource,
  start: ArtboardId,
): PrototypePlayer {
  const [state, setState] = useState(() => startPlayer(start));
  const stateRef = useRef(state);
  const sourceRef = useRef(source);
  sourceRef.current = source;

  const methods = useMemo(() => {
    const commit = (next: PlayerState) => {
      if (next === stateRef.current) return;
      stateRef.current = next;
      setState(next);
    };
    const context = (): PlayerContext => {
      const current = sourceRef.current;
      return {
        library: current.library,
        hasScreen: (id) => current.artboard(id) !== undefined,
        node: (id) => current.node(id),
      };
    };
    return {
      getState: () => stateRef.current,
      run: (action: Action, from: RunFrom) => {
        const result = runAction(stateRef.current, action, context(), from);
        commit(result.state);
        return result;
      },
      undo: (undo: Undo) => commit(applyUndo(stateRef.current, undo)),
      back: () => commit(back(stateRef.current)),
      closeOverlay: () => commit(closeOverlay(stateRef.current)),
      restart: () => commit(restart(stateRef.current)),
      goTo: (
        artboardId: ArtboardId,
        options?: {
          transition?: Transition;
          reverse?: boolean;
          keepStart?: boolean;
        },
      ) => commit(goTo(stateRef.current, artboardId, options)),
      dismissNotice: () => commit(dismissNotice(stateRef.current)),
    };
  }, []);

  // A new starting screen starts the prototype again there.
  const startRef = useRef(start);
  useEffect(() => {
    if (startRef.current === start) return;
    startRef.current = start;
    methods.goTo(start);
  }, [start, methods]);

  // Ask for what shows now and for every screen one step away, so a click
  // finds its destination already loaded.
  useEffect(() => {
    const current = sourceRef.current;
    if (!current.load) return;
    const wanted = new Set<ArtboardId>();
    for (const visit of showingVisits(state)) {
      wanted.add(visit.artboardId);
      for (const node of current.nodes(visit.artboardId) ?? []) {
        for (const interaction of node.interactions ?? []) {
          const screen = targetScreen(interaction);
          if (screen && current.artboard(screen)) wanted.add(screen);
        }
      }
    }
    current.load([...wanted]);
  });

  return useMemo(() => ({ state, ...methods }), [state, methods]);
}
