import { LiveEditor } from "@/data/live/live-editor";
import { standInData } from "@/data/stand-in";
import { RenderPage } from "@/features/render-worker";
import { MotionRoot } from "@/motion";
import { matchRoute } from "@/routes/match";
import { EditorProvider } from "@/shell/context";
import { EditorShell } from "@/shell/editor-shell";

export default function App() {
  const route = matchRoute(window.location.pathname, window.location.search);
  if (route.kind === "render") return <RenderPage />;
  return (
    <MotionRoot>
      {route.kind === "project" ? (
        <LiveEditor projectId={route.projectId} />
      ) : (
        <EditorProvider data={standInData}>
          <EditorShell />
        </EditorProvider>
      )}
    </MotionRoot>
  );
}
