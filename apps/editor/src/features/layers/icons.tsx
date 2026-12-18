// Small 16px glyphs drawn in-house with a 1.5 stroke, matching the editor's
// icon weight, so the layer tree tells layer types apart at a glance.

import type { NodeKind } from "@delight/protocol";
import type { ReactNode } from "react";

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export function KindIcon({ kind }: { kind: NodeKind | "artboard" }) {
  switch (kind) {
    case "artboard":
      return (
        <Glyph>
          <path d="M4 1.5v13M12 1.5v13M1.5 4h13M1.5 12h13" />
        </Glyph>
      );
    case "frame":
      return (
        <Glyph>
          <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
        </Glyph>
      );
    case "group":
      return (
        <Glyph>
          <rect
            x="2.5"
            y="2.5"
            width="11"
            height="11"
            rx="1.5"
            strokeDasharray="2 2"
          />
        </Glyph>
      );
    case "text":
      return (
        <Glyph>
          <path d="M3.5 3.5h9M8 3.5v9" />
        </Glyph>
      );
    case "shape":
      return (
        <Glyph>
          <circle cx="8" cy="8" r="5.5" />
        </Glyph>
      );
    case "image":
      return (
        <Glyph>
          <rect x="2" y="3" width="12" height="10" rx="1.5" />
          <path d="m2.5 11 3.5-3.5 3 3 2-2 2.5 2.5" />
        </Glyph>
      );
    case "instance":
      return (
        <Glyph>
          <path d="M8 1.5 14.5 8 8 14.5 1.5 8Z" />
        </Glyph>
      );
  }
}

export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <Glyph>
      <path d={open ? "m4.5 6 3.5 3.5L11.5 6" : "m6 4.5 3.5 3.5L6 11.5"} />
    </Glyph>
  );
}

export function EyeIcon({ hidden }: { hidden: boolean }) {
  return (
    <Glyph>
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
      {hidden ? <path d="m2.5 2.5 11 11" /> : null}
    </Glyph>
  );
}

export function LockIcon({ locked }: { locked: boolean }) {
  return (
    <Glyph>
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d={locked ? "M5 7V5a3 3 0 0 1 6 0v2" : "M5 7V5a3 3 0 0 1 5.8-1"} />
    </Glyph>
  );
}

export function MoreIcon() {
  return (
    <Glyph>
      <circle cx="3.5" cy="8" r="0.75" />
      <circle cx="8" cy="8" r="0.75" />
      <circle cx="12.5" cy="8" r="0.75" />
    </Glyph>
  );
}
