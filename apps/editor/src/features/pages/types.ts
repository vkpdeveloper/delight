import type {
  Actor,
  Artboard,
  Op,
  Page,
  PresenceState,
} from "@delight/protocol";
import type { ReactNode } from "react";

/** Draws an actor badge. W2-02 passes W1-16's `ActorBadge`. */
export type RenderActor = (actor: Actor) => ReactNode;

/** Everything the pages panel needs. Data comes in, edits leave as ops. */
export interface PagesPanelProps {
  pages: readonly Page[];
  /** Every artboard in the project, to count and list them per page. */
  artboards: readonly Artboard[];
  /** Live presence, to show who is on a page before it is deleted. */
  presence: readonly PresenceState[];
  currentPageId: string | undefined;
  onOpenPage: (pageId: string) => void;
  /** Edits leave as ops with a short label; W2-02 sends them as one write. */
  onWrite: (ops: Op[], label: string) => void;
  renderActor: RenderActor;
  /** Chooses the ID of a new page. Defaults to a fresh UUID v7 page ID. */
  createId?: () => string;
}
