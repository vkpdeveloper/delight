import type { CSSProperties, ReactNode } from "react";
import type { AgentColorSlot, Collaborator } from "@/data/model";
import { cn } from "@/lib/utils";
import {
  AGENT_BG,
  AGENT_BORDER,
  AGENT_TEXT,
  STATE_WORD,
} from "@/shell/agent-identity";

/**
 * Agent overlays for the canvas, kept in screen size while the world
 * zooms: they sit inside the zoomed layer and undo its scale through the
 * --zoom variable the canvas sets.
 */
const unscale = "scale-(--unzoom)";

/** "Codex · Writing" with three soft dots, on an artboard's top-right corner. */
export function AgentTag({
  agent,
  onClick,
  changes,
}: {
  agent: Collaborator;
  onClick?: () => void;
  changes?: number;
}) {
  const slot = agent.colorSlot ?? 1;
  const working =
    agent.state === "reading" ||
    agent.state === "writing" ||
    agent.state === "checking";
  const state =
    agent.state === "done" && changes
      ? `Done, ${changes} changes`
      : STATE_WORD[agent.state];

  return (
    <div
      data-agent-overlay=""
      className={cn(
        "pointer-events-none absolute right-0 bottom-full origin-bottom-right pb-1",
        unscale,
      )}
    >
      {/* The button is 24px tall so it stays easy to hit; the pill inside is 20px. */}
      <button
        type="button"
        onClick={onClick}
        onPointerDown={(event) => event.stopPropagation()}
        aria-label={`${agent.name}, ${state}. Follow`}
        className="group/tag pointer-events-auto flex h-6 items-center rounded-full outline-none"
      >
        <span
          className={cn(
            "flex h-5 animate-agent-in items-center gap-1 whitespace-nowrap rounded-full px-2 font-medium text-2xs text-agent-foreground shadow-raised group-focus-visible/tag:ring-2 group-focus-visible/tag:ring-ring group-focus-visible/tag:ring-offset-1",
            AGENT_BG[slot],
          )}
        >
          {agent.name} · {state}
          {working ? <WorkingDots /> : null}
        </span>
      </button>
    </div>
  );
}

function WorkingDots() {
  return (
    <span aria-hidden="true" className="ml-0.5 flex items-center gap-0.5">
      {[0, 200, 400].map((delay) => (
        <span
          key={delay}
          className="size-1 animate-agent-dots rounded-full bg-current"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}

/**
 * An agent's cursor with its name underneath. Show it only where the
 * agent really is, such as on the layer it has selected; when that moves,
 * the cursor glides there.
 */
export function AgentCursor({
  name,
  slot,
  x,
  y,
}: {
  name: string;
  slot: AgentColorSlot;
  x: number;
  y: number;
}) {
  return (
    <div
      aria-hidden="true"
      data-agent-overlay=""
      className="pointer-events-none absolute top-0 left-0 transition-[translate] duration-500 ease-delight"
      style={{ translate: `${x}px ${y}px` }}
    >
      <div className={cn("flex origin-top-left flex-col items-start", unscale)}>
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          width={16}
          height={16}
          className={cn("drop-shadow-sm", AGENT_TEXT[slot])}
        >
          <path
            d="M2.5 1.5 13 8.2l-4.6.9-2.2 4.4z"
            fill="currentColor"
            stroke="white"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
        </svg>
        <span
          className={cn(
            "mt-0.5 ml-3 rounded-full px-1.5 py-px font-medium text-2xs text-agent-foreground shadow-raised",
            AGENT_BG[slot],
          )}
        >
          {name}
        </span>
      </div>
    </div>
  );
}

/**
 * How an agent's write lands: a dashed outline at the final bounds at
 * once, the content fading in inside it, then the outline turning solid
 * and fading away. Nothing around it moves.
 */
export function AgentWrite({
  slot,
  delay = 0,
  className,
  style,
  children,
}: {
  slot: AgentColorSlot;
  delay?: number;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className={cn("relative", className)} style={style}>
      <div
        className="animate-agent-content"
        style={{ animationDelay: `${delay + 120}ms` }}
      >
        {children}
      </div>
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute animate-agent-outline rounded-[inherit] opacity-0",
          AGENT_BORDER[slot],
        )}
        style={{
          animationDelay: `${delay}ms`,
          inset: "calc(-3px * var(--unzoom, 1))",
          borderWidth: "calc(1px * var(--unzoom, 1))",
        }}
      />
    </div>
  );
}
