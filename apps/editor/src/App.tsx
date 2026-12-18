import { standInData } from "@/data/stand-in";
import { EditorProvider } from "@/shell/context";
import { EditorShell } from "@/shell/editor-shell";

export default function App() {
  return (
    <EditorProvider data={standInData}>
      <EditorShell />
    </EditorProvider>
  );
}
