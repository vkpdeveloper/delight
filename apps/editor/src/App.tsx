import { LiveEditor } from "@/data/live/live-editor";
import { standInData } from "@/data/stand-in";
import { RenderPage } from "@/features/render-worker";
import { createStartApi, StartScreen } from "@/features/start";
import { MotionRoot } from "@/motion";
import { matchRoute } from "@/routes/match";
import { EditorProvider } from "@/shell/context";
import { EditorShell } from "@/shell/editor-shell";

const startApi = createStartApi();

export default function App() {
  const route = matchRoute(
    window.location.pathname,
    window.location.search,
    import.meta.env.DEV ? "stand-in" : "start",
  );
  if (route.kind === "render") return <RenderPage />;
  return (
    <MotionRoot>
      {route.kind === "project" ? (
        <LiveEditor projectId={route.projectId} />
      ) : route.kind === "start" ? (
        <StartScreen api={startApi} />
      ) : (
        <EditorProvider data={standInData}>
          <EditorShell />
        </EditorProvider>
      )}
    </MotionRoot>
  );
}
