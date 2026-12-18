import {
  SegmentedList,
  SegmentedTab,
  Tabs,
  TabsPanel,
} from "@/components/ui/tabs";
import { useEditor, useEditorState } from "@/shell/context";
import type { LeftTab } from "@/shell/editor-store";
import { AssetsSlot, LayersSlot, LibrarySlot } from "@/shell/slot-content";
import type { SlotPlace } from "@/shell/slots";

/** Layers, Library and Assets behind one segmented control. */
export function LeftPanel({ place }: { place: SlotPlace }) {
  const { actions } = useEditor();
  const tab = useEditorState((s) => s.leftTab);

  return (
    <Tabs
      value={tab}
      onValueChange={(value: LeftTab) => actions.setLeftTab(value)}
      className="min-h-0 flex-1"
    >
      <SegmentedList aria-label="Left panel" className="mx-2 mb-2">
        <SegmentedTab value="layers">Layers</SegmentedTab>
        <SegmentedTab value="library">Library</SegmentedTab>
        <SegmentedTab value="assets">Assets</SegmentedTab>
      </SegmentedList>
      <TabsPanel value="layers" keepMounted>
        <LayersSlot place={place} />
      </TabsPanel>
      <TabsPanel value="library">
        <LibrarySlot place={place} />
      </TabsPanel>
      <TabsPanel value="assets">
        <AssetsSlot place={place} />
      </TabsPanel>
    </Tabs>
  );
}
