// React access to the open project's live session.

import type { Actor } from "@delight/protocol";
import {
  createContext,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";
import { ActorBadge } from "@/features/presence";
import type { LiveSession, LiveView } from "./session";

const SessionContext = createContext<LiveSession | null>(null);

export function LiveSessionProvider({
  session,
  children,
}: {
  session: LiveSession;
  children: ReactNode;
}) {
  return (
    <SessionContext.Provider value={session}>
      {children}
    </SessionContext.Provider>
  );
}

export function useLiveSession(): LiveSession {
  const session = useContext(SessionContext);
  if (!session) {
    throw new Error("useLiveSession must be used inside LiveSessionProvider");
  }
  return session;
}

/** Re-renders at most once a frame while the project changes. */
export function useLiveVersion(session: LiveSession): number {
  return useSyncExternalStore(
    session.subscribe,
    session.getVersion,
    session.getVersion,
  );
}

/** The project with this person's pending writes drawn in. */
export function useLiveView(): LiveView {
  const session = useLiveSession();
  useLiveVersion(session);
  return session.view();
}

/** Re-renders when an actor is learned or changes. */
export function useActors(session: LiveSession) {
  useSyncExternalStore(
    session.actors.subscribe,
    session.actors.getVersion,
    session.actors.getVersion,
  );
  return session.actors;
}

/** How every feature draws an actor. */
export function renderActor(actor: Actor): ReactNode {
  return <ActorBadge actor={actor} size="compact" />;
}
