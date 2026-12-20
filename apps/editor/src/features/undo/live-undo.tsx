// Undo and redo for one live project: records every write the editor sends
// and shows the buttons in a small pill above the tool dock.

import { useEffect, useState } from "react";
import { isMac } from "@/shell/shortcuts";
import { UndoController } from "./controller";
import { connectUndo, sessionHost, type UndoSession } from "./live";
import { UndoToolbar } from "./undo-toolbar";

export function LiveUndo({ session }: { session: UndoSession }) {
  const [controller] = useState(() => new UndoController(sessionHost(session)));
  useEffect(() => connectUndo(controller, session), [controller, session]);

  return (
    <div className="pointer-events-none fixed bottom-16 left-1/2 z-20 hidden -translate-x-1/2 md:block">
      <div
        className="pointer-events-auto rounded-xl bg-island px-1.5 py-1 shadow-island inset-ring inset-ring-border"
        role="toolbar"
        aria-label="Undo"
      >
        <UndoToolbar
          controller={controller}
          modifier={isMac() ? "⌘" : "Ctrl+"}
          note="above"
        />
      </div>
    </div>
  );
}
