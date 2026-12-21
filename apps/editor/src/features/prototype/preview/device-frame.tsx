// The device a prototype plays on: a phone or tablet with its bezel, a
// browser window with its title bar, or the bare screen. The frame is drawn
// in CSS at the device's own size; the stage scales it as a whole.

import { Lock } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { FrameMetrics } from "./devices";

export interface DeviceFrameProps {
  frame: FrameMetrics;
  viewport: { width: number; height: number };
  /** Shown in a browser frame's address bar. */
  title: string;
  children: ReactNode;
}

/** The bezel's color: the same near-black in both themes, like hardware. */
const BEZEL = "#0E0E0F";

export function DeviceFrame({
  frame,
  viewport,
  title,
  children,
}: DeviceFrameProps) {
  const width = viewport.width + frame.left + frame.right;
  const height = viewport.height + frame.top + frame.bottom;
  const screen: CSSProperties = {
    left: frame.left,
    top: frame.top,
    width: viewport.width,
    height: viewport.height,
    borderRadius: frame.screenRadius,
  };
  const hardware =
    frame.style === "phone" ||
    frame.style === "phone-island" ||
    frame.style === "phone-hole" ||
    frame.style === "tablet";

  return (
    <div
      data-device-frame={frame.style}
      className={cn(
        "relative shrink-0",
        frame.style === "browser" &&
          "overflow-hidden bg-island shadow-dialog inset-ring inset-ring-border",
        frame.style === "none" && "shadow-dialog",
        hardware && "shadow-dialog",
      )}
      style={{
        width,
        height,
        borderRadius: frame.radius,
        background: hardware ? BEZEL : undefined,
        // The bezel's edge catches a little light, drawn inside its edge.
        boxShadow: hardware
          ? "inset 0 0 0 1px rgb(255 255 255 / 0.12), inset 0 0 0 3px rgb(0 0 0 / 0.6)"
          : undefined,
      }}
    >
      {frame.style === "browser" ? <BrowserBar title={title} /> : null}
      <div
        className={cn(
          "absolute isolate overflow-hidden bg-background",
          frame.style === "none" && "hairline-over [--hairline:var(--border)]",
        )}
        style={screen}
      >
        {children}
        {frame.style === "phone-island" ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 left-1/2 z-50 h-8 w-28 -translate-x-1/2 rounded-full"
            style={{ background: BEZEL }}
          />
        ) : null}
        {frame.style === "phone-hole" ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-3 left-1/2 z-50 size-3 -translate-x-1/2 rounded-full"
            style={{ background: BEZEL }}
          />
        ) : null}
      </div>
      {frame.style === "tablet" ? (
        <span
          aria-hidden="true"
          className="absolute left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-white/15"
          style={{ top: frame.top / 2 - 3 }}
        />
      ) : null}
    </div>
  );
}

function BrowserBar({ title }: { title: string }) {
  return (
    <div
      aria-hidden="true"
      className="absolute inset-x-0 top-0 flex h-10 items-center gap-3 border-border border-b px-3.5"
    >
      <span className="flex gap-1.5">
        <span className="size-2.5 rounded-full bg-muted-foreground/25" />
        <span className="size-2.5 rounded-full bg-muted-foreground/25" />
        <span className="size-2.5 rounded-full bg-muted-foreground/25" />
      </span>
      <span className="mx-auto flex h-6 w-full max-w-md min-w-0 items-center justify-center gap-1.5 rounded-md bg-field px-3 text-muted-foreground text-xs">
        <Icon icon={Lock} className="size-3 shrink-0" />
        <span className="truncate">{title}</span>
      </span>
      <span className="w-12" />
    </div>
  );
}
