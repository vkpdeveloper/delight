import { Badge } from "@/components/ui/badge";
import {
  SegmentedList,
  SegmentedTab,
  Tabs,
  TabsPanel,
} from "@/components/ui/tabs";
import { useEditor, useEditorState } from "@/shell/context";
import type { RightTab } from "@/shell/editor-store";
import {
  ActivitySlot,
  InspectorSlot,
  IssuesSlot,
  PrototypeSlot,
} from "@/shell/slot-content";

/** Design, Prototype, Activity and Issues behind one segmented control. */
export function RightPanel() {
  const { actions, data } = useEditor();
  const tab = useEditorState((s) => s.rightTab);
  const issueCount = data.issues.length;

  return (
    <Tabs
      value={tab}
      onValueChange={(value: RightTab) => actions.setRightTab(value)}
      className="min-h-0 flex-1"
    >
      {/* Four tabs share the island, so they sit a little closer. */}
      <SegmentedList aria-label="Inspector" className="mx-2 mb-1">
        <SegmentedTab value="design" className="px-1.5 text-[13px]">
          Design
        </SegmentedTab>
        <SegmentedTab value="prototype" className="px-1.5 text-[13px]">
          Prototype
        </SegmentedTab>
        <SegmentedTab value="activity" className="px-1.5 text-[13px]">
          Activity
        </SegmentedTab>
        <SegmentedTab value="issues" className="px-1.5 text-[13px]">
          Issues
          {issueCount > 0 ? <Badge tone="iris">{issueCount}</Badge> : null}
        </SegmentedTab>
      </SegmentedList>
      <TabsPanel value="design">
        <InspectorSlot place="island" />
      </TabsPanel>
      <TabsPanel value="prototype">
        <PrototypeSlot place="island" />
      </TabsPanel>
      <TabsPanel value="activity">
        <ActivitySlot place="island" />
      </TabsPanel>
      <TabsPanel value="issues">
        <IssuesSlot place="island" />
      </TabsPanel>
    </Tabs>
  );
}
