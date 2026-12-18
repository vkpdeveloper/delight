import { useEffect } from "react";
import { startViewerWorker } from "./worker";

/** Lends this editor's preview to the render queue for `projectId`. */
export function useRenderWorker(projectId: string | undefined): void {
  useEffect(() => {
    if (!projectId) return;
    return startViewerWorker(projectId);
  }, [projectId]);
}
