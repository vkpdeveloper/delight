// The prototype drawn over the canvas while the Prototype tab is open: a
// line from each layer to the screen it goes to (dashed for overlays, red
// when the screen is gone) and a badge above each screen a flow starts on.
// It only draws; the canvas underneath keeps every click.

import type { Artboard, ArtboardId, Node, NodeId } from "@delight/protocol";
import { Play } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import type { Box, CanvasTransform } from "@/features/presence";
import { cn } from "@/lib/utils";

/** One line: a layer to the screen its interactions show. */
export interface Connection {
  key: string;
  from: NodeId;
  fromArtboard: ArtboardId;
  to: ArtboardId;
  kind: "navigate" | "overlay";
  /** Where the screen is: on this page, on another, or gone. */
  target: "page" | "elsewhere" | "missing";
  targetName?: string;
}

/** Every line the screens on a page draw, one per layer and screen. */
export function buildConnections(
  pageArtboards: readonly Artboard[],
  nodesOf: (artboardId: ArtboardId) => readonly Node[] | undefined,
  artboardOf: (artboardId: ArtboardId) => Artboard | undefined,
): Connection[] {
  const onPage = new Set(pageArtboards.map((artboard) => artboard.id));
  const out: Connection[] = [];
  const seen = new Set<string>();
  for (const artboard of pageArtboards) {
    for (const node of nodesOf(artboard.id) ?? []) {
      for (const interaction of node.interactions ?? []) {
        const action = interaction.action;
        if (
          action.kind !== "navigate" &&
          action.kind !== "openOverlay" &&
          action.kind !== "swapOverlay"
        ) {
          continue;
        }
        const kind = action.kind === "navigate" ? "navigate" : "overlay";
        const key = `${node.id}>${action.artboardId}>${kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const target = artboardOf(action.artboardId);
        out.push({
          key,
          from: node.id,
          fromArtboard: artboard.id,
          to: action.artboardId,
          kind,
          target: !target
            ? "missing"
            : onPage.has(target.id)
              ? "page"
              : "elsewhere",
          targetName: target?.name,
        });
      }
    }
  }
  return out;
}

/** A canvas-space box on the screen. */
export function toScreen(box: Box, transform: CanvasTransform): Box {
  return {
    x: box.x * transform.scale + transform.x,
    y: box.y * transform.scale + transform.y,
    width: box.width * transform.scale,
    height: box.height * transform.scale,
  };
}

export interface Connector {
  /** The curve, in screen pixels. */
  d: string;
  /** The arrowhead at the end. */
  arrow: string;
  start: { x: number; y: number };
  end: { x: number; y: number };
}

const ARROW = 7;

function arrowAt(x: number, y: number, direction: 1 | -1): string {
  const back = x - direction * ARROW;
  return `M ${back} ${y - ARROW / 2} L ${x} ${y} L ${back} ${y + ARROW / 2} Z`;
}

/**
 * A curve from a layer to a screen, both in screen pixels: out of the
 * layer's side that faces the screen, into the screen's near edge.
 */
export function connectorPath(from: Box, to: Box): Connector {
  const fromCenter = from.x + from.width / 2;
  const toCenter = to.x + to.width / 2;
  const direction: 1 | -1 = toCenter >= fromCenter ? 1 : -1;
  const start = {
    x: direction === 1 ? from.x + from.width : from.x,
    y: from.y + from.height / 2,
  };
  const end = {
    x: direction === 1 ? to.x : to.x + to.width,
    y: to.y + Math.min(32, to.height / 2),
  };
  const reach = Math.max(40, Math.abs(end.x - start.x) / 2);
  const c1 = start.x + direction * reach;
  const c2 = end.x - direction * reach;
  return {
    d: `M ${start.x} ${start.y} C ${c1} ${start.y} ${c2} ${end.y} ${end.x} ${end.y}`,
    arrow: arrowAt(end.x, end.y, direction),
    start,
    end,
  };
}

/** A short line out of a layer, for a screen on another page or gone. */
export function stubPath(from: Box): Connector {
  const start = { x: from.x + from.width, y: from.y + from.height / 2 };
  const end = { x: start.x + 48, y: start.y };
  return {
    d: `M ${start.x} ${start.y} L ${end.x} ${end.y}`,
    arrow: arrowAt(end.x, end.y, 1),
    start,
    end,
  };
}

export interface PrototypeConnectionsProps {
  /** The screens on the page, in order. */
  artboards: readonly Artboard[];
  nodesOf(artboardId: ArtboardId): readonly Node[] | undefined;
  /** Any screen in the project. */
  artboardOf(artboardId: ArtboardId): Artboard | undefined;
  /** A layer's or an artboard's box in canvas space, if it is drawn. */
  resolve(id: string): Box | undefined;
  transform: CanvasTransform;
  selection: readonly string[];
}

export function PrototypeConnections({
  artboards,
  nodesOf,
  artboardOf,
  resolve,
  transform,
  selection,
}: PrototypeConnectionsProps) {
  const connections = buildConnections(artboards, nodesOf, artboardOf);
  const selected = new Set(selection);
  const focused = (connection: Connection) =>
    selected.has(connection.from) ||
    selected.has(connection.fromArtboard) ||
    selected.has(connection.to);
  const anyFocused = connections.some(focused);
  const flows = artboards.filter((artboard) => artboard.flow !== undefined);

  const lines = connections.flatMap((connection) => {
    // A link to its own screen has nowhere to go on the canvas.
    if (connection.to === connection.fromArtboard) return [];
    const fromBox = resolve(connection.from);
    if (!fromBox) return [];
    const from = toScreen(fromBox, transform);
    const toBox =
      connection.target === "page" ? resolve(connection.to) : undefined;
    const path = toBox
      ? connectorPath(from, toScreen(toBox, transform))
      : stubPath(from);
    const label =
      connection.target === "missing"
        ? "Missing screen"
        : connection.target === "elsewhere"
          ? `${connection.targetName ?? "Screen"} (another page)`
          : undefined;
    return [{ connection, path, label }];
  });

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      data-prototype-connections=""
      aria-hidden="true"
    >
      <svg
        className="absolute inset-0 size-full overflow-visible"
        aria-hidden="true"
      >
        {lines.map(({ connection, path }) => {
          const broken = connection.target === "missing";
          const strong = focused(connection);
          const color = broken ? "var(--destructive)" : "var(--iris)";
          return (
            <g
              key={connection.key}
              data-connection={connection.kind}
              data-target={connection.target}
              opacity={anyFocused && !strong ? 0.35 : 1}
            >
              <path
                d={path.d}
                fill="none"
                stroke={color}
                strokeWidth={strong ? 2 : 1.5}
                strokeDasharray={
                  connection.kind === "overlay" || broken ? "5 4" : undefined
                }
                strokeLinecap="round"
              />
              <path d={path.arrow} fill={color} />
              <circle cx={path.start.x} cy={path.start.y} r={3} fill={color} />
            </g>
          );
        })}
      </svg>
      {lines.map(({ connection, path, label }) =>
        label ? (
          <span
            key={`${connection.key}-label`}
            className={cn(
              "absolute max-w-48 -translate-y-1/2 truncate rounded-full bg-popover px-1.5 py-0.5 text-2xs shadow-sm inset-ring inset-ring-border",
              connection.target === "missing"
                ? "text-destructive"
                : "text-muted-foreground",
            )}
            style={{ left: path.end.x + 4, top: path.end.y }}
          >
            {label}
          </span>
        ) : null,
      )}
      {flows.map((artboard) => {
        const box = resolve(artboard.id);
        if (!box) return null;
        const screen = toScreen(box, transform);
        return (
          <span
            key={`flow-${artboard.id}`}
            data-flow-badge={artboard.id}
            className="absolute flex max-w-60 -translate-y-full items-center gap-1 truncate rounded-full bg-iris px-2 py-0.5 font-medium text-2xs text-white shadow-sm"
            style={{ left: screen.x, top: screen.y - 24 }}
          >
            <Icon icon={Play} className="size-3 fill-current" />
            <span className="truncate">{artboard.flow?.name}</span>
          </span>
        );
      })}
    </div>
  );
}
