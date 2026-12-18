// AgentLogo: the real marks of the agent tools that connect to Delight, one
// set for every place the editor names one: the Connect an agent dialog,
// avatars, cursors and who made a change. `mark` (the default) draws the
// logo alone, in its own colours where it has them and in the text colour
// otherwise; `tile` draws it as the tool's app icon, on its own colours.
// See README.md for where the marks come from.

import { type ReactNode, useId } from "react";
import { cn } from "@/lib/utils";
import { AGENT_BRANDS, type AgentBrand } from "./brands";
import { ANTIGRAVITY_BLOBS, LOGO_PATHS } from "./logo-paths";

export type AgentLogoVariant = "tile" | "mark";

/** Every tool with a mark; `other` is a plain agent's head. */
export type AgentLogoName = AgentBrand;
export const AGENT_LOGO_NAMES: readonly AgentLogoName[] = AGENT_BRANDS;

/**
 * Marks drawn in their own colour when shown alone; the rest take the text
 * colour, so they read in light and dark. Codex, Gemini and Antigravity draw
 * their own art.
 */
const MARK_COLORS: Partial<Record<AgentBrand, string>> = {
  claudeCode: "#d97757",
  claude: "#d97757",
  junie: "#47e054",
};

interface TileColors {
  /** The app icon's background. */
  background: string;
  /** The logo's colour on it; `art` brands draw their own colours. */
  foreground: string | "art";
}

const TILES: Record<AgentBrand, TileColors> = {
  claudeCode: { background: "#1f1e1d", foreground: "#d97757" },
  claude: { background: "#d97757", foreground: "#ffffff" },
  codex: { background: "#ffffff", foreground: "art" },
  cursor: { background: "#14120b", foreground: "#edecec" },
  copilot: { background: "#000000", foreground: "#ffffff" },
  antigravity: { background: "#ffffff", foreground: "art" },
  gemini: { background: "#ffffff", foreground: "art" },
  opencode: { background: "#000000", foreground: "#ffffff" },
  zed: { background: "#084ccf", foreground: "#ffffff" },
  junie: { background: "#000000", foreground: "#47e054" },
  windsurf: { background: "#0b100f", foreground: "#ffffff" },
  cline: { background: "#18181b", foreground: "#ffffff" },
  kiro: { background: "#9046ff", foreground: "#ffffff" },
  amp: { background: "#f34e3f", foreground: "#ffffff" },
  rooCode: { background: "#000000", foreground: "#ffffff" },
  other: { background: "#3b3a37", foreground: "#ffffff" },
};

/** Zed's logo is drawn with the non-zero rule; the rest use even-odd. */
const NONZERO = new Set<AgentBrand>(["zed"]);

/** Tiles this light or this dark get a hairline so they keep an edge. */
const LIGHT_TILES = new Set(["#ffffff"]);
const DARK_TILES = new Set([
  "#000000",
  "#14120b",
  "#0b100f",
  "#18181b",
  "#1f1e1d",
]);

/** The tile's background colour, for anything drawn to match it. */
export function agentTileBackground(brand: AgentBrand): string {
  return TILES[brand].background;
}

function Mark({ brand, fill }: { brand: AgentBrand; fill: string }) {
  if (brand === "other") {
    // No logo is known: a plain agent, a rounded head with two eyes.
    return (
      <g
        fill="none"
        stroke={fill}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2.2}
      >
        <rect x="3.75" y="6.5" width="16.5" height="13" rx="3.75" />
        <path d="M12 6.5V3.5M9 12.75v.5M15 12.75v.5" />
      </g>
    );
  }
  const rule = NONZERO.has(brand) ? "nonzero" : "evenodd";
  return (
    <g clipRule={rule} fill={fill} fillRule={rule}>
      {LOGO_PATHS[brand].map((d) => (
        <path key={d} d={d} />
      ))}
    </g>
  );
}

function CodexArt({ uid }: { uid: string }) {
  const gradient = `${uid}-codex`;
  return (
    <>
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={gradient}
          x1="12"
          x2="12"
          y1="0"
          y2="24"
        >
          <stop stopColor="#b1a7ff" />
          <stop offset=".5" stopColor="#7a9dff" />
          <stop offset="1" stopColor="#3941ff" />
        </linearGradient>
      </defs>
      <Mark brand="codex" fill={`url(#${gradient})`} />
    </>
  );
}

function GeminiArt({ uid }: { uid: string }) {
  const [d] = LOGO_PATHS.gemini;
  const green = `${uid}-gemini-green`;
  const red = `${uid}-gemini-red`;
  const yellow = `${uid}-gemini-yellow`;
  return (
    <>
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={green}
          x1="7"
          x2="11"
          y1="15.5"
          y2="12"
        >
          <stop stopColor="#08b962" />
          <stop offset="1" stopColor="#08b962" stopOpacity="0" />
        </linearGradient>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={red}
          x1="8"
          x2="11.5"
          y1="5.5"
          y2="11"
        >
          <stop stopColor="#f94543" />
          <stop offset="1" stopColor="#f94543" stopOpacity="0" />
        </linearGradient>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={yellow}
          x1="3.5"
          x2="17.5"
          y1="13.5"
          y2="12"
        >
          <stop stopColor="#fabc12" />
          <stop offset=".46" stopColor="#fabc12" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={d} fill="#3186ff" />
      <path d={d} fill={`url(#${green})`} />
      <path d={d} fill={`url(#${red})`} />
      <path d={d} fill={`url(#${yellow})`} />
    </>
  );
}

function AntigravityArt({ uid }: { uid: string }) {
  const [d] = LOGO_PATHS.antigravity;
  const mask = `${uid}-antigravity`;
  return (
    <>
      <defs>
        <mask
          height="23"
          id={mask}
          maskUnits="userSpaceOnUse"
          width="24"
          x="0"
          y="1"
        >
          <path d={d} fill="#fff" />
        </mask>
        {ANTIGRAVITY_BLOBS.map((blob, index) => (
          <filter
            colorInterpolationFilters="sRGB"
            filterUnits="userSpaceOnUse"
            height={blob.height}
            id={`${mask}-${index}`}
            key={blob.d}
            width={blob.width}
            x={blob.x}
            y={blob.y}
          >
            <feGaussianBlur stdDeviation={blob.blur} />
          </filter>
        ))}
      </defs>
      <g mask={`url(#${mask})`}>
        {ANTIGRAVITY_BLOBS.map((blob, index) => (
          <path
            d={blob.d}
            fill={blob.fill}
            filter={`url(#${mask}-${index})`}
            key={blob.d}
          />
        ))}
      </g>
    </>
  );
}

function Tile({ brand, uid }: { brand: AgentBrand; uid: string }) {
  const { background, foreground } = TILES[brand];
  const edge = LIGHT_TILES.has(background)
    ? "rgba(0,0,0,0.12)"
    : DARK_TILES.has(background)
      ? "rgba(255,255,255,0.12)"
      : undefined;
  let art: ReactNode;
  if (brand === "codex") {
    art = <CodexArt uid={uid} />;
  } else if (brand === "gemini") {
    art = <GeminiArt uid={uid} />;
  } else if (brand === "antigravity") {
    art = <AntigravityArt uid={uid} />;
  } else {
    art = <Mark brand={brand} fill={foreground} />;
  }
  return (
    <>
      <rect fill={background} height="24" rx="5.4" width="24" />
      {/* Every logo sits in the middle 15 of the tile's 24 units. */}
      <g transform="translate(4.5 4.5) scale(0.625)">{art}</g>
      {edge === undefined ? null : (
        <rect
          fill="none"
          height="23.5"
          rx="5.15"
          stroke={edge}
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
          width="23.5"
          x="0.25"
          y="0.25"
        />
      )}
    </>
  );
}

/** The logo alone: its own colours where it has them, else the text colour. */
function LoneMark({ brand, uid }: { brand: AgentBrand; uid: string }) {
  if (brand === "codex") return <CodexArt uid={uid} />;
  if (brand === "gemini") return <GeminiArt uid={uid} />;
  if (brand === "antigravity") return <AntigravityArt uid={uid} />;
  return <Mark brand={brand} fill={MARK_COLORS[brand] ?? "currentColor"} />;
}

export interface AgentLogoProps {
  name: AgentLogoName;
  /** `mark` (the default) is the logo alone; `tile` the tool's app icon. */
  variant?: AgentLogoVariant;
  /**
   * Names the logo for screen readers, such as "Claude Code". Without it
   * the logo is decoration and the text beside it says which tool it is.
   */
  label?: string;
  className?: string;
}

/** An agent tool's logo, sized by `className` (16 px by default). */
export function AgentLogo({
  name,
  variant = "mark",
  label,
  className,
}: AgentLogoProps) {
  const brand = name;
  // Gradient, mask and filter ids must be unique on the page, and plain
  // letters so they work inside url(#…).
  const uid = `agent-logo-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  return (
    <svg
      aria-hidden={label === undefined ? true : undefined}
      aria-label={label}
      className={cn("inline-block size-4 shrink-0", className)}
      data-agent-logo={brand}
      data-variant={variant}
      focusable="false"
      role={label === undefined ? undefined : "img"}
      viewBox="0 0 24 24"
    >
      {variant === "tile" ? (
        <Tile brand={brand} uid={uid} />
      ) : (
        <LoneMark brand={brand} uid={uid} />
      )}
    </svg>
  );
}
