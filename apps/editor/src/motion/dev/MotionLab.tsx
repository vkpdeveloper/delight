import type { CursorTarget, Point } from "@delight/protocol";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useCursorSpring } from "../cursor-spring";
import { animateLayout, captureLayout } from "../layout";
import { Presence } from "../presence";
import { arrive } from "../presets";
import { createFrameProbe, type FrameReport } from "../probe";
import { useReducedMotion } from "../reduced-motion";
import { MotionRoot } from "../root";
import { useAgentWriteSequencer } from "../sequence";

/**
 * A page for trying every motion helper by hand: a panel that opens and
 * closes, cards that arrive, leave and glide, an agent cursor that leads
 * its writes, and a frame probe to check it all stays at 60 fps. Mount it
 * anywhere during development; it holds no editor data.
 */

const artboardId = "ab_motionlab01";
const agentId = "act_motionlab01";

const spots: Point[] = [
  { x: 40, y: 40 },
  { x: 260, y: 60 },
  { x: 140, y: 180 },
  { x: 320, y: 220 },
];

interface Card {
  id: number;
  spot: number;
}

interface LabPatch {
  subscriptionId: string;
  actorId: string;
  cursor: CursorTarget;
  card: Card;
}

const agentColor = "#e5484d";

const button =
  "rounded-md px-2.5 h-7 text-sm ring-1 ring-border bg-secondary hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export function MotionLab() {
  return (
    <MotionRoot>
      <MotionLabBody />
    </MotionRoot>
  );
}

function MotionLabBody() {
  const reduced = useReducedMotion();
  const [panelOpen, setPanelOpen] = useState(true);
  const [cards, setCards] = useState<Card[]>([]);
  const [cursor, setCursor] = useState<CursorTarget | undefined>(undefined);
  const [report, setReport] = useState<FrameReport | undefined>(undefined);
  const [probing, setProbing] = useState(false);
  const nextId = useRef(1);
  const probe = useRef(createFrameProbe());
  const elements = useRef(new Map<number, HTMLElement>());

  const sequencer = useAgentWriteSequencer<LabPatch>({
    moveCursor: (_actorId, target) => setCursor(target),
    arrive: (patch) => setCards((current) => [...current, patch.card]),
  });

  const spring = useCursorSpring(cursor, {
    resolve: (target) =>
      target.kind === "point"
        ? {
            point: { x: target.x, y: target.y },
            bounds: { x: 0, y: 0, width: 400, height: 280 },
          }
        : undefined,
    onLand: () => sequencer.cursorLanded(agentId),
  });

  useEffect(() => {
    const running = probe.current;
    return () => {
      running.stop();
    };
  }, []);

  const agentWrite = () => {
    const card = { id: nextId.current++, spot: cards.length % spots.length };
    const spot = spots[card.spot] ?? { x: 0, y: 0 };
    const target: CursorTarget = { kind: "point", artboardId, ...spot };
    // The runtime sends presence first and the patch a moment later.
    sequencer.presence({
      actor: {
        id: agentId,
        kind: "agent",
        displayName: "Amber Falcon",
        color: agentColor,
      },
      cursor: target,
    });
    window.setTimeout(() => {
      sequencer.patch({
        subscriptionId: "sub_motionlab01",
        actorId: agentId,
        cursor: target,
        card,
      });
    }, 30);
  };

  const shuffle = () => {
    const before = new Map<number, ReturnType<typeof captureLayout>>();
    for (const [id, element] of elements.current) {
      before.set(id, captureLayout(element));
    }
    const step = (card: Card) => ({
      ...card,
      spot: (card.spot + 1) % spots.length,
    });
    setCards((current) => current.map(step));
    requestAnimationFrame(() => {
      for (const [id, element] of elements.current) {
        const first = before.get(id);
        if (first) animateLayout(element, first);
      }
    });
  };

  const toggleProbe = () => {
    if (probe.current.running) {
      setReport(probe.current.stop());
      setProbing(false);
    } else {
      setReport(undefined);
      probe.current.start();
      setProbing(true);
    }
  };

  const mode = reduced ? "Reduced motion is on." : "Full motion.";
  const fps = report ? Math.round(report.medianFps) : 0;
  const frames = report
    ? ` ${report.frames} frames, ${report.dropped} dropped, median ${fps} fps.`
    : "";
  const status = `${mode}${frames}`;

  return (
    <div className="flex gap-4 p-4 text-sm text-foreground">
      <Presence show={panelOpen} kind="panel" aria-label="Sample panel">
        <div className="w-48 rounded-lg bg-card p-3 ring-1 ring-border">
          A panel that slides and fades.
        </div>
      </Presence>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={button}
            onClick={() => setPanelOpen(!panelOpen)}
          >
            {panelOpen ? "Close panel" : "Open panel"}
          </button>
          <button type="button" className={button} onClick={agentWrite}>
            Agent writes a card
          </button>
          <button type="button" className={button} onClick={shuffle}>
            Move every card
          </button>
          <button
            type="button"
            className={button}
            onClick={() => setCards((current) => current.slice(1))}
          >
            Delete a card
          </button>
          <button type="button" className={button} onClick={toggleProbe}>
            {probing ? "Stop frame probe" : "Start frame probe"}
          </button>
        </div>
        <p className="text-muted-foreground">{status}</p>
        <div className="relative h-[280px] w-[400px] overflow-hidden rounded-lg bg-card ring-1 ring-border">
          <AnimatePresence>
            {cards.map((card) => {
              const spot = spots[card.spot] ?? { x: 0, y: 0 };
              const preset = arrive({ reduced });
              return (
                <motion.div
                  key={card.id}
                  ref={(element: HTMLDivElement | null) => {
                    if (element) elements.current.set(card.id, element);
                    else elements.current.delete(card.id);
                  }}
                  className="absolute h-10 w-24 rounded-md bg-muted ring-1 ring-border"
                  style={{ left: spot.x, top: spot.y }}
                  initial={preset.initial}
                  animate={preset.animate}
                  exit={preset.exit}
                />
              );
            })}
          </AnimatePresence>
          {spring.visible ? (
            <motion.div
              aria-hidden
              className="pointer-events-none absolute top-0 left-0 rounded-full px-2 py-0.5 text-xs text-white"
              style={{ x: spring.x, y: spring.y, backgroundColor: agentColor }}
            >
              Amber Falcon
            </motion.div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
