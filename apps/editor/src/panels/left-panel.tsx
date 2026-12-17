import {
  SegmentedList,
  SegmentedTab,
  Tabs,
  TabsPanel,
} from "@/components/ui/tabs";
import { AssetsPanel } from "@/panels/assets-panel";
import { LayersPanel } from "@/panels/layers-panel";
import { LibraryPanel } from "@/panels/library-panel";
import { useEditor, useEditorState } from "@/shell/context";
import type { LeftTab } from "@/shell/editor-store";

/** Layers, Library and Assets behind one segmented control. */
export function LeftPanel({ idPrefix }: { idPrefix: string }) {
  const { actions } = useEditor();
  const tab = useEditorState((s) => s.leftTab);

  return (
    <Tabs
      value={tab}
      onValueChange={(value: LeftTab) => actions.setLeftTab(value)}
      className="min-h-0 flex-1"
    >
      <SegmentedList aria-label="Left panel" className="mx-2 mb-1">
        <SegmentedTab value="layers">Layers</SegmentedTab>
        <SegmentedTab value="library">Library</SegmentedTab>
        <SegmentedTab value="assets">Assets</SegmentedTab>
      </SegmentedList>
      <TabsPanel value="layers" keepMounted>
        <LayersPanel idPrefix={idPrefix} />
      </TabsPanel>
      <TabsPanel value="library">
        <LibraryPanel />
      </TabsPanel>
      <TabsPanel value="assets">
        <AssetsPanel />
      </TabsPanel>
    </Tabs>
  );
}
