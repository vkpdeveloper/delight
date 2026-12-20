import { Badge } from "@/components/ui/badge";
import {
  SegmentedList,
  SegmentedTab,
  Tabs,
  TabsPanel,
} from "@/components/ui/tabs";
import { useEditor, useEditorState } from "@/shell/context";
import type { RightTab } from "@/shell/editor-store";
import { ActivitySlot, InspectorSlot, IssuesSlot } from "@/shell/slot-content";

/** Design, Activity and Issues behind one segmented control. */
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
      <SegmentedList aria-label="Inspector" className="mx-3 mb-1">
        <SegmentedTab value="design">Design</SegmentedTab>
        <SegmentedTab value="activity">Activity</SegmentedTab>
        <SegmentedTab value="issues">
          Issues
          {issueCount > 0 ? <Badge tone="iris">{issueCount}</Badge> : null}
        </SegmentedTab>
      </SegmentedList>
      <TabsPanel value="design">
        <InspectorSlot place="island" />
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
