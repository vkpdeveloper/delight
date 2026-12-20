import {
  type CSSProperties,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import { AgentLogo } from "@/components/agent-logo";
import type { AgentColorSlot, Collaborator } from "@/data/model";
import { cn } from "@/lib/utils";
import {
  AGENT_BG,
  AGENT_BORDER,
  AGENT_TEXT,
  describeModel,
  STATE_WORD,
} from "@/shell/agent-identity";

/** A crisp edge inside a label and a soft two-layer shadow under it. */
const LABEL_SHADOW =
  "shadow-[inset_0_0_0_1px_rgb(255_255_255/0.18),0_1px_2px_rgb(0_0_0/0.14),0_6px_16px_-4px_rgb(0_0_0/0.24)]";

/** The agent's tool logo as a small round chip inside a label, if known. */
function LogoChip({ agent }: { agent: Collaborator }) {
  const brand = agent.brand;
  if (brand === undefined || brand === "other") return null;
  return (
    <AgentLogo
      name={brand}
      variant="tile"
      className="size-4 rounded-full shadow-[0_0_0_1px_rgb(0_0_0/0.08)]"
    />
  );
}

/** Whether a label starts with the tool's logo chip. */
function hasLogo(agent: Collaborator): boolean {
  return agent.brand !== undefined && agent.brand !== "other";
}

/**
 * Agent overlays for the canvas, kept in screen size while the world
 * zooms: they sit inside the zoomed layer and undo its scale through the
 * --zoom variable the canvas sets.
 */
const unscale = "scale-(--unzoom)";

/** Vertical step between stacked tags: a 24px tag and a 4px gap. */
const TAG_PITCH = 28;

/**
 * Lifts agent tags that would overlap on screen at this zoom, so each
 * stays readable and big enough to hit. Tags keep a fixed screen size
 * while artboards shrink, so two neighbouring artboards' tags collide
 * when zoomed out. It reads only data attributes, never layout, so it is
 * cheap to run on every frame of a glide.
 */
export function layoutAgentTags(world: HTMLElement, zoom: number): void {
  const tags = Array.from(
    world.querySelectorAll<HTMLElement>("[data-agent-tag]"),
  )
    .map((element) => ({
      element,
      right: Number(element.dataset.anchorX) * zoom,
      bottom: Number(element.dataset.anchorY) * zoom,
      width: Number(element.dataset.width) || 0,
    }))
    .sort((a, b) => a.right - b.right);

  const placed: { left: number; right: number; bottom: number }[] = [];
  for (const tag of tags) {
    const left = tag.right - tag.width;
    const clashes = (level: number) =>
      placed.some(
        (other) =>
          left < other.right + 4 &&
          tag.right > other.left - 4 &&
          Math.abs(tag.bottom - level * TAG_PITCH - other.bottom) < TAG_PITCH,
      );
    let level = 0;
    while (level < tags.length && clashes(level)) level += 1;
    placed.push({
      left,
      right: tag.right,
      bottom: tag.bottom - level * TAG_PITCH,
    });
    const lift = String(level);
    if (tag.element.style.getPropertyValue("--tag-lift") !== lift) {
      tag.element.style.setProperty("--tag-lift", lift);
    }
  }
}

/** "Codex · Writing" with three soft dots, on an artboard's top-right corner. */
export function AgentTag({
  agent,
  onClick,
  changes,
  anchor,
}: {
  agent: Collaborator;
  onClick?: () => void;
  changes?: number;
  /**
   * The tag's top-right corner in world units. With it, the canvas can
   * lift tags that would overlap at the current zoom (see layoutAgentTags).
   */
  anchor?: { x: number; y: number };
}) {
  const slot = agent.colorSlot ?? 1;
  const working =
    agent.state === "reading" ||
    agent.state === "writing" ||
    agent.state === "checking";
  const state =
    agent.state === "done" && changes
      ? `Done, ${changes} ${changes === 1 ? "change" : "changes"}`
      : STATE_WORD[agent.state];

  const tagRef = useRef<HTMLDivElement>(null);
  const label = `${agent.name} · ${state}`;
  const showLogo = hasLogo(agent);
  // The tag's width in screen pixels, read once per label (and again when
  // the logo chip comes or goes) so the canvas can stack tags without
  // measuring layout while it moves.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the width changes with the label and the logo chip
  useLayoutEffect(() => {
    const tag = tagRef.current;
    if (tag) tag.dataset.width = String(tag.offsetWidth);
  }, [label, showLogo]);

  return (
    <div
      ref={tagRef}
      data-agent-overlay=""
      data-agent-tag={anchor ? "" : undefined}
      data-anchor-x={anchor?.x}
      data-anchor-y={anchor?.y}
      className={cn(
        "pointer-events-none absolute right-0 bottom-full origin-bottom-right pb-1",
        unscale,
      )}
    >
      {/* The button is 24px tall so it stays easy to hit; the pill inside is 22px. */}
      <button
        type="button"
        onClick={onClick}
        onPointerDown={(event) => event.stopPropagation()}
        aria-label={`${agent.name}, ${state}. Follow`}
        style={{ translate: `0 calc(var(--tag-lift, 0) * -${TAG_PITCH}px)` }}
        className="group/tag pointer-events-auto flex h-6 items-center rounded-full outline-none transition-[translate] duration-200 ease-delight"
      >
        <span
          className={cn(
            "flex h-[22px] animate-agent-in items-center gap-1.5 whitespace-nowrap rounded-full pr-2.5 text-2xs text-agent-foreground [--focus-ring:var(--agent-foreground)] group-focus-visible/tag:focus-ring",
            showLogo ? "pl-[3px]" : "pl-2.5",
            LABEL_SHADOW,
            AGENT_BG[slot],
          )}
        >
          <LogoChip agent={agent} />
          <span className="font-semibold">{agent.name}</span>
          <span className="opacity-85">{state}</span>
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
 * A soft, rounded pointer whose tip sits near (4.2, 4.2) on a 24px grid;
 * the same shape as the live editor's cursors.
 */
const POINTER_PATH =
  "M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z";

/**
 * An agent's cursor with a label tucked against its tail: the tool's
 * logo, the agent's name and its model. Show it only where the agent
 * really is, such as on the layer it has selected; when that moves, the
 * cursor glides there.
 */
export function AgentCursor({
  agent,
  x,
  y,
}: {
  agent: Collaborator;
  x: number;
  y: number;
}) {
  const slot = agent.colorSlot ?? 1;
  const model = describeModel(agent);
  return (
    <div
      aria-hidden="true"
      data-agent-overlay=""
      className="pointer-events-none absolute top-0 left-0 transition-[translate] duration-500 ease-delight"
      style={{ translate: `${x}px ${y}px` }}
    >
      <div className={cn("relative origin-top-left", unscale)}>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width={24}
          height={24}
          className={cn(
            "absolute -top-[4.2px] -left-[4.2px] overflow-visible [filter:drop-shadow(0_1px_1.5px_rgb(0_0_0/0.3))_drop-shadow(0_4px_10px_rgb(0_0_0/0.16))]",
            AGENT_TEXT[slot],
          )}
        >
          <path
            d={POINTER_PATH}
            fill="currentColor"
            stroke="white"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
        </svg>
        <span
          className={cn(
            "absolute top-[16px] left-[12px] flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-[4px_11px_11px_11px] pr-2.5 text-2xs text-agent-foreground",
            hasLogo(agent) ? "pl-[3px]" : "pl-2.5",
            LABEL_SHADOW,
            AGENT_BG[slot],
          )}
        >
          <LogoChip agent={agent} />
          <span className="font-semibold">{agent.name}</span>
          {model ? <span className="opacity-75">{model}</span> : null}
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
