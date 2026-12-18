import {
  type CSSProperties,
  StrictMode,
  useEffect,
  useMemo,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  type AgentPresence,
  CanvasEngine,
  CanvasStore,
  DelightCanvas,
  type FakeAgentsRun,
  fakeAgentsArea,
  generatePage,
  runFakeAgents,
  useCanvasFollowing,
  useCanvasStats,
  useCanvasZoomPercent,
} from "../src/index";
import { capFrameRate } from "./frame-cap";
import { type BenchMode, type BenchReport, runBenchmark } from "./scenario";

/**
 * Benchmark and demo page.
 *
 *   ?scenario=bench            the generated page, explore by hand
 *   ?scenario=bench&auto=1     run the automatic benchmark and report
 *   ?scenario=agents           two fake agents build artboards
 *   &nodes=N &seed=N           page size and seed (bench: 100000 nodes)
 *   &mode=uncapped             tell the benchmark Chrome runs without vsync
 *   &mode=capped&cap=300       the same, with the page's frames held to 300/s
 *   &motion=reduced            force reduced motion
 *   &theme=dark                the dark editor theme
 */

const params = new URLSearchParams(location.search);
const scenario = params.get("scenario") === "agents" ? "agents" : "bench";
const auto = params.get("auto") === "1";
const modeParam = params.get("mode");
const benchMode: BenchMode =
  modeParam === "uncapped" || modeParam === "capped" ? modeParam : "vsync";
const frameCap =
  benchMode === "capped" ? Math.max(1, Number(params.get("cap")) || 300) : null;
// Before the engine exists, so every frame request on the page goes through it.
if (frameCap !== null) capFrameRate(frameCap);
const nodes = Number(
  params.get("nodes") ?? (scenario === "agents" ? 400 : 100_000),
);
const seed = Number(params.get("seed") ?? 1);
const motion = params.get("motion") === "reduced" ? "reduced" : "auto";
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");

const t0 = performance.now();
const page = generatePage({
  nodes,
  seed,
  ...(scenario === "agents"
    ? { screens: 2, denseNodes: 60, longNodes: 60 }
    : {}),
});
const generateMs = performance.now() - t0;
const t1 = performance.now();
const store = new CanvasStore(page.snapshot);
const storeMs = performance.now() - t1;
const engine = new CanvasEngine({ store, motion });
const agentOrigin = { x: 0, y: page.bounds.y + page.bounds.height + 600 };
let mountedAt = 0;
let benchStarted = false;

declare global {
  interface Window {
    __delightBench?: BenchReport | { error: string };
    __delightEngine?: CanvasEngine;
  }
}
window.__delightEngine = engine;

async function report(result: BenchReport | { error: string }) {
  window.__delightBench = result;
  try {
    await fetch("/__delight-bench/report", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(result),
    });
  } catch {
    // Opened by hand without the runner: the result stays on the page.
  }
}

const panel: CSSProperties = {
  position: "absolute",
  top: 12,
  left: 12,
  display: "flex",
  flexDirection: "column",
  gap: 6,
  maxWidth: 380,
  padding: "10px 12px",
  borderRadius: 12,
  background: "rgb(255 255 255 / 0.94)",
  boxShadow: "0 1px 2px rgb(28 27 25 / 0.04), 0 4px 16px rgb(28 27 25 / 0.06)",
  font: '12px/1.45 "Geist Mono", ui-monospace, monospace',
  color: "#1c1b19",
};

const button: CSSProperties = {
  font: '500 12px/1 "Geist", ui-sans-serif, system-ui, sans-serif',
  padding: "6px 10px",
  borderRadius: 8,
  border: 0,
  background: "#f1f0ec",
  color: "#1c1b19",
  cursor: "pointer",
};

function Hud({
  phase,
  result,
  agents,
  onRunAgents,
}: {
  phase: string;
  result: BenchReport | null;
  agents: readonly AgentPresence[];
  onRunAgents: () => void;
}) {
  const stats = useCanvasStats(engine, 500);
  const zoom = useCanvasZoomPercent(engine);
  return (
    <div style={panel}>
      <strong style={{ fontFamily: "Geist, system-ui, sans-serif" }}>
        Delight canvas · {scenario}
      </strong>
      <span>
        {stats.totalNodes.toLocaleString()} nodes · {stats.artboards} artboards
        · {zoom}%
      </span>
      <span>
        frame p50 {stats.frameP50.toFixed(1)} ms · p95{" "}
        {stats.frameP95.toFixed(1)} ms
      </span>
      <span>
        mounted {stats.mountedArtboards} artboards ·{" "}
        {stats.mountedNodes.toLocaleString()} nodes
        {stats.revealingArtboards > 0
          ? ` · ${stats.revealingArtboards} filling`
          : ""}
      </span>
      <span>
        previews {stats.previews} · {(stats.previewBytes / 1048576).toFixed(1)}{" "}
        MB
      </span>
      {auto ? <span>benchmark: {result ? "done" : phase}</span> : null}
      {result ? (
        <span>
          worst p95 {result.summary.worstP95} ms ·{" "}
          {result.summary.phasesMeeting60}/{result.summary.phasesMeasured}{" "}
          phases at 60 fps
        </span>
      ) : null}
      {!auto ? (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" style={button} onClick={() => engine.fitPage()}>
            Fit page
          </button>
          <button type="button" style={button} onClick={onRunAgents}>
            Run agents
          </button>
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              style={button}
              onClick={() => engine.followAgent(agent.id)}
            >
              Follow {agent.client}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FollowPill() {
  const following = useCanvasFollowing(engine);
  if (!following) return null;
  const agent = engine.agents.list().find((a) => a.id === following);
  return (
    <div
      style={{
        position: "absolute",
        top: 12,
        left: "50%",
        transform: "translateX(-50%)",
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "6px 6px 6px 12px",
        borderRadius: 9999,
        background: "#ffffff",
        boxShadow:
          "0 1px 2px rgb(28 27 25 / 0.04), 0 4px 16px rgb(28 27 25 / 0.06)",
        font: '500 12px/1 "Geist", ui-sans-serif, system-ui, sans-serif',
      }}
    >
      Following {agent?.client ?? agent?.name ?? "agent"}
      <span style={{ color: "#6b6862" }}>Esc</span>
      <button
        type="button"
        style={button}
        onClick={() => engine.stopFollowing()}
      >
        Stop
      </button>
    </div>
  );
}

function App() {
  const [phase, setPhase] = useState("starting");
  const [result, setResult] = useState<BenchReport | null>(null);
  const [agents, setAgents] = useState<readonly AgentPresence[]>([]);
  const [run, setRun] = useState<FakeAgentsRun | null>(null);

  const initialCamera = useMemo(() => {
    if (scenario !== "agents") return "fit" as const;
    // Look at the area the agents will build in.
    const area = fakeAgentsArea(agentOrigin);
    const width = window.innerWidth;
    const height = window.innerHeight;
    const zoom = Math.min(
      width / (area.width + 160),
      height / (area.height + 160),
      1,
    );
    return {
      zoom,
      x: width / 2 - (area.x + area.width / 2) * zoom,
      y: height / 2 - (area.y + area.height / 2) * zoom,
    };
  }, []);

  const startAgents = () => {
    run?.stop();
    // Clear what the last run built, as a remote change so it fades out.
    const built = store
      .getArtboardIds()
      .filter((id) => id.startsWith("demo-"))
      .map((id) => ({ op: "delete" as const, id }));
    if (built.length > 0) store.apply(built, { kind: "remote" });
    const next = runFakeAgents({
      store,
      origin: agentOrigin,
      onPresence: (list) => {
        engine.setAgents(list);
        setAgents(list);
      },
    });
    setRun(next);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on mount
  useEffect(() => {
    mountedAt = performance.now();
    if (auto && scenario === "bench" && !benchStarted) {
      benchStarted = true;
      runBenchmark({
        engine,
        page,
        mode: benchMode,
        frameCap,
        timings: { generateMs, storeMs, mountedAt },
        onPhase: setPhase,
        onAgents: setAgents,
      })
        .then((r) => {
          setResult(r);
          return report(r);
        })
        .catch((error: unknown) => {
          const message =
            error instanceof Error
              ? `${error.message}\n${error.stack}`
              : String(error);
          setPhase(`failed: ${message}`);
          return report({ error: message });
        });
    }
    if (scenario === "agents") {
      const timer = setTimeout(startAgents, 600);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, []);

  return (
    <DelightCanvas
      engine={engine}
      initialCamera={initialCamera}
      label="Benchmark canvas"
      onIntent={(intent) => {
        if (intent.type === "agent") engine.followAgent(intent.agentId);
      }}
    >
      <Hud
        phase={phase}
        result={result}
        agents={agents}
        onRunAgents={startAgents}
      />
      <FollowPill />
    </DelightCanvas>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
