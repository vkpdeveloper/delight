import { Badge } from "@/components/ui/badge";
import {
  SegmentedList,
  SegmentedTab,
  Tabs,
  TabsPanel,
} from "@/components/ui/tabs";
import { ActivityPanel } from "@/panels/activity-panel";
import { DesignPanel } from "@/panels/inspector/design-panel";
import { IssuesPanel } from "@/panels/issues-panel";
import { useEditor, useEditorState } from "@/shell/context";
import type { RightTab } from "@/shell/editor-store";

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
      <SegmentedList aria-label="Inspector" className="mx-2 mb-1">
        <SegmentedTab value="design">Design</SegmentedTab>
        <SegmentedTab value="activity">Activity</SegmentedTab>
        <SegmentedTab value="issues">
          Issues
          {issueCount > 0 ? <Badge tone="iris">{issueCount}</Badge> : null}
        </SegmentedTab>
      </SegmentedList>
      <TabsPanel value="design">
        <DesignPanel />
      </TabsPanel>
      <TabsPanel value="activity">
        <ActivityPanel />
      </TabsPanel>
      <TabsPanel value="issues">
        <IssuesPanel />
      </TabsPanel>
    </Tabs>
  );
}
