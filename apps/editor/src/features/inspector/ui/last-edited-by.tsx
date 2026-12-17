// Who last changed the selection, drawn by the shell's actor badge.

import { useInspector } from "./context";

export function LastEditedBy() {
  const { nodes, getActor, renderActor } = useInspector();
  const first = nodes[0]?.lastEditedBy;
  if (first === undefined) return null;
  if (nodes.some((node) => node.lastEditedBy !== first)) return null;
  const actor = getActor(first);
  return (
    <div className="flex min-w-0 items-center gap-2 border-border border-t px-3 py-2 text-2xs text-muted-foreground">
      <span className="shrink-0">Last edited by</span>
      <span className="min-w-0 truncate" data-actor={first}>
        {actor === undefined
          ? "Someone no longer in this project"
          : renderActor(actor)}
      </span>
    </div>
  );
}
