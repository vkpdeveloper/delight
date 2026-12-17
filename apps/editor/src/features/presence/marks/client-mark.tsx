// Client marks: small in-house glyphs, one per client kind, always shown with
// (or announced as) the client's label, so Codex and Claude read apart at a
// glance by shape as well as by name. No third-party logo files are used.

import { type ClientKind, clientKindLabel } from "@delight/protocol";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** One glyph per client kind, drawn on a 16 × 16 grid. */
export const CLIENT_GLYPHS: Record<ClientKind, ReactNode> = {
  // A terminal prompt: chevron and cursor line.
  codex: (
    <>
      <path d="M3 4.5 6.5 8 3 11.5" {...STROKE} />
      <path d="M8.5 11.5h4.5" {...STROKE} />
    </>
  ),
  // A spark over a cursor line: the assistant at work in a terminal.
  claudeCode: (
    <>
      <path d="M8 2.5v6M5 4l6 3M11 4 5 7" {...STROKE} />
      <path d="M4 12.5h8" {...STROKE} />
    </>
  ),
  // A spark of four strokes.
  claude: (
    <path
      d="M8 2.5v11M2.5 8h11M4.1 4.1l7.8 7.8M11.9 4.1l-7.8 7.8"
      {...STROKE}
    />
  ),
  // A pointer arrow.
  cursor: <path d="M4 2.5v10l3-2.6 2 4 1.8-.9-2-3.9H13z" {...STROKE} />,
  // Angle brackets around a slash.
  vscode: (
    <>
      <path d="M5 4.5 1.8 8 5 11.5M11 4.5 14.2 8 11 11.5" {...STROKE} />
      <path d="M9.2 3.5 6.8 12.5" {...STROKE} />
    </>
  ),
  // A four-pointed star.
  gemini: (
    <path
      d="M8 1.8c.5 3.3 2.9 5.7 6.2 6.2-3.3.5-5.7 2.9-6.2 6.2-.5-3.3-2.9-5.7-6.2-6.2 3.3-.5 5.7-2.9 6.2-6.2z"
      {...STROKE}
    />
  ),
  // A generic agent: a rounded head with two eyes.
  other: (
    <>
      <rect x="2.5" y="4" width="11" height="9" rx="2.5" {...STROKE} />
      <path d="M8 4V2.2M6 8.5v.01M10 8.5v.01" {...STROKE} />
    </>
  ),
};

export interface ClientMarkProps {
  kind: ClientKind;
  /** Show the label text beside the glyph; otherwise it is screen-reader only. */
  showLabel?: boolean;
  className?: string;
}

/** A client kind's glyph and label, in the current text color. */
export function ClientMark({
  kind,
  showLabel = true,
  className,
}: ClientMarkProps) {
  const label = clientKindLabel(kind);
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1", className)}
      data-client-kind={kind}
    >
      <svg
        aria-hidden="true"
        className="size-3 shrink-0"
        focusable="false"
        viewBox="0 0 16 16"
      >
        {CLIENT_GLYPHS[kind]}
      </svg>
      {showLabel ? (
        <span className="whitespace-nowrap">{label}</span>
      ) : (
        <span className="sr-only">{label}</span>
      )}
    </span>
  );
}
