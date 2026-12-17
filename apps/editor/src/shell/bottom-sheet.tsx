import { type CSSProperties, useEffect, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import {
  SegmentedList,
  SegmentedTab,
  Tabs,
  TabsPanel,
} from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { ActivityPanel } from "@/panels/activity-panel";
import { DesignPanel } from "@/panels/inspector/design-panel";
import { IssuesPanel } from "@/panels/issues-panel";
import { LayersPanel } from "@/panels/layers-panel";
import { useEditor, useEditorState } from "@/shell/context";
import type { SheetSnap, SheetTab } from "@/shell/editor-store";

/** Height of the sheet's handle and tabs, always visible at the bottom. */
export const SHEET_PEEK = 76;
/** The sheet stops below the top bar when it is fully open. */
const SHEET_TOP_GAP = 56;

const SNAPS: readonly SheetSnap[] = ["peek", "half", "full"];

/** How much of the sheet shows at each snap, in pixels. */
export function sheetVisibleHeight(snap: SheetSnap, viewport: number): number {
  const full = Math.max(SHEET_PEEK, viewport - SHEET_TOP_GAP);
  if (snap === "full") return full;
  if (snap === "half") return Math.min(full, Math.round(viewport * 0.5));
  return SHEET_PEEK;
}

const SNAP_LABEL: Record<SheetSnap, string> = {
  peek: "Show panel",
  half: "Expand panel",
  full: "Collapse panel",
};

/**
 * On a phone the panels live in one bottom sheet: Layers, Design, Activity
 * and Issues. It rests at a peek, half or full height and follows the
 * finger while dragged. Only transform changes, so it stays smooth.
 */
export function BottomSheet() {
  const { data, actions, store } = useEditor();
  const snap = useEditorState((s) => s.sheetSnap);
  const tab = useEditorState((s) => s.sheetTab);
  const hidden = useEditorState((s) => s.presenting);
  const sheetRef = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const draggedRef = useRef(false);
  const issueCount = data.issues.length;

  // Dragging the handle moves the sheet with the finger, then settles on
  // the nearest snap, leaning the way it was flicked.
  useEffect(() => {
    const handle = handleRef.current;
    const sheet = sheetRef.current;
    if (!handle || !sheet) return;
    let drag: {
      id: number;
      startY: number;
      startVisible: number;
      lastY: number;
      lastTime: number;
      velocity: number;
      moved: boolean;
    } | null = null;

    const onDown = (event: PointerEvent) => {
      const viewport = window.innerHeight;
      drag = {
        id: event.pointerId,
        startY: event.clientY,
        startVisible: sheetVisibleHeight(store.get().sheetSnap, viewport),
        lastY: event.clientY,
        lastTime: event.timeStamp,
        velocity: 0,
        moved: false,
      };
      handle.setPointerCapture?.(event.pointerId);
    };

    const onMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const delta = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(delta) < 4) return;
      drag.moved = true;
      const dt = Math.max(1, event.timeStamp - drag.lastTime);
      drag.velocity = (event.clientY - drag.lastY) / dt;
      drag.lastY = event.clientY;
      drag.lastTime = event.timeStamp;
      const viewport = window.innerHeight;
      const visible = Math.min(
        sheetVisibleHeight("full", viewport),
        Math.max(SHEET_PEEK, drag.startVisible - delta),
      );
      sheet.setAttribute("data-dragging", "");
      sheet.style.setProperty(
        "--sheet-drag",
        `${sheetVisibleHeight("full", viewport) - visible}px`,
      );
    };

    const onUp = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const { moved, startY, startVisible, velocity } = drag;
      drag = null;
      handle.releasePointerCapture?.(event.pointerId);
      sheet.removeAttribute("data-dragging");
      sheet.style.removeProperty("--sheet-drag");
      if (!moved) return;
      // A drag swallows the click that would otherwise toggle the sheet.
      draggedRef.current = true;
      const viewport = window.innerHeight;
      const visible = startVisible - (event.clientY - startY) - velocity * 180;
      let best: SheetSnap = "peek";
      let distance = Number.POSITIVE_INFINITY;
      for (const candidate of SNAPS) {
        const gap = Math.abs(sheetVisibleHeight(candidate, viewport) - visible);
        if (gap < distance) {
          best = candidate;
          distance = gap;
        }
      }
      actions.setSheet(best);
    };

    handle.addEventListener("pointerdown", onDown);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
    return () => {
      handle.removeEventListener("pointerdown", onDown);
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
    };
  }, [actions, store]);

  const toggle = () => {
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    actions.setSheet(
      snap === "peek" ? "half" : snap === "half" ? "full" : "peek",
    );
  };

  const offset: Record<SheetSnap, string> = {
    peek: `calc(100% - ${SHEET_PEEK}px)`,
    half: "calc(100% - 50dvh)",
    full: "0px",
  };

  return (
    <section
      ref={sheetRef}
      aria-label="Panels"
      inert={hidden}
      data-snap={snap}
      style={
        {
          height: `calc(100dvh - ${SHEET_TOP_GAP}px)`,
          "--sheet-y": hidden ? "calc(100% + 16px)" : offset[snap],
        } as CSSProperties
      }
      className="fixed inset-x-0 bottom-0 z-30 flex translate-y-(--sheet-y) flex-col rounded-t-2xl bg-island text-card-foreground shadow-popover ring-1 ring-border transition-[translate] duration-220 ease-delight data-dragging:translate-y-(--sheet-drag) data-dragging:transition-none"
    >
      <button
        ref={handleRef}
        type="button"
        aria-label={SNAP_LABEL[snap]}
        aria-expanded={snap !== "peek"}
        onClick={toggle}
        className="flex h-6 w-full shrink-0 touch-none items-center justify-center rounded-t-2xl outline-none focus-visible:bg-accent"
      >
        <span aria-hidden="true" className="h-1 w-9 rounded-full bg-border" />
      </button>
      <Tabs
        value={tab}
        onValueChange={(value: SheetTab) =>
          actions.setSheet(snap === "peek" ? "half" : snap, value)
        }
        className="min-h-0 flex-1"
      >
        <SegmentedList aria-label="Panels" className="mx-3 mb-2">
          <SegmentedTab value="layers">Layers</SegmentedTab>
          <SegmentedTab value="design">Design</SegmentedTab>
          <SegmentedTab value="activity">Activity</SegmentedTab>
          <SegmentedTab value="issues">
            Issues
            {issueCount > 0 ? <Badge tone="iris">{issueCount}</Badge> : null}
          </SegmentedTab>
        </SegmentedList>
        <div
          inert={snap === "peek"}
          className={cn(
            "flex min-h-0 flex-1 flex-col transition-opacity duration-220 ease-delight",
            snap === "peek" && "opacity-0",
          )}
        >
          <TabsPanel value="layers" keepMounted>
            <LayersPanel idPrefix="sheet" />
          </TabsPanel>
          <TabsPanel value="design">
            <DesignPanel />
          </TabsPanel>
          <TabsPanel value="activity">
            <ActivityPanel />
          </TabsPanel>
          <TabsPanel value="issues">
            <IssuesPanel />
          </TabsPanel>
        </div>
      </Tabs>
    </section>
  );
}
