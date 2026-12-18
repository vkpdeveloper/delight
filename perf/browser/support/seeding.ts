// Seeds the browser-scale dataset (`../dataset.ts`) into the Atom project
// of a running server, through MCP, the way an agent would build it. Used
// by `seed.ts` and by the Playwright run's global setup.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DATASET_VERSION,
  denseInserts,
  describeDataset,
  HUGE_PAGE,
  hugeInserts,
  insertOp,
  PROJECT,
  SCALE_PAGE,
  SCREENS,
  screenInsert,
  structureOps,
} from "../dataset";
import { PerfAgent } from "./agent";

export const SEED_MARKER = "perf-browser-seed.json";

/** The huge page's name while seeding runs; renamed when it is done. */
const SEEDING_NAME = "Huge artboard (seeding)";
const DONE_NAME = "Huge artboard";

export interface SeedReport {
  seconds: number;
  writes: number;
  nodes: number;
  alreadySeeded: boolean;
}

function log(line: string): void {
  process.stdout.write(`[seed] ${line}\n`);
}

export async function seed(baseUrl: string): Promise<SeedReport> {
  const started = Date.now();
  const agent = await PerfAgent.join(baseUrl, PROJECT, "Perf Seeder");
  const pages = await agent.refresh();
  const huge = pages.find((summary) => summary.page.id === HUGE_PAGE);
  if (huge?.page.name === DONE_NAME) {
    log("The dataset is already in this project.");
    return { seconds: 0, writes: 0, nodes: 0, alreadySeeded: true };
  }
  if (huge || pages.some((summary) => summary.page.id === SCALE_PAGE)) {
    throw new Error(
      "This project holds a partly seeded dataset. Start again from a fresh seed_atom folder.",
    );
  }

  let writes = 0;
  let nodes = 0;

  // Pages and artboards.
  const structure = structureOps();
  // The huge page starts with a name that says seeding hasn't finished.
  const hugePage = structure.find((op) => op.id === HUGE_PAGE);
  if (hugePage) hugePage.name = SEEDING_NAME;
  await agent.write(structure, "Adding the browser-scale pages", {
    document: true,
  });
  writes += 1;
  log(`pages and ${structure.length - 2} artboards added`);

  // Screens, two per write.
  for (let screen = 0; screen < SCREENS; screen += 2) {
    const batch = [screenInsert(screen)];
    if (screen + 1 < SCREENS) batch.push(screenInsert(screen + 1));
    await agent.write(batch.map(insertOp), "Seeding screens", {
      artboards: batch.map((op) => op.artboardId),
    });
    writes += 1;
    nodes += batch.reduce((sum, op) => sum + op.nodes.length, 0);
    if ((screen + 2) % 30 === 0) {
      log(`${screen + 2} of ${SCREENS} screens, ${nodes} nodes`);
    }
  }

  for (const [name, ops] of [
    ["dense artboard", denseInserts()],
    ["huge artboard", hugeInserts()],
  ] as const) {
    for (const op of ops) {
      await agent.write([insertOp(op)], `Seeding the ${name}`, {
        artboards: [op.artboardId],
      });
      writes += 1;
      nodes += op.nodes.length;
    }
    log(`${name} done, ${nodes} nodes in all`);
  }

  await agent.write(
    [{ op: "renamePage", pageId: HUGE_PAGE, name: DONE_NAME }],
    "Finishing the browser-scale seed",
    { document: true },
  );
  writes += 1;
  const seconds = (Date.now() - started) / 1000;
  log(`${nodes} nodes in ${writes} writes, ${seconds.toFixed(1)} s`);
  return { seconds, writes, nodes, alreadySeeded: false };
}

/** Records in `dir` that its project holds the dataset. */
export function writeMarker(dir: string, report: SeedReport): void {
  writeFileSync(
    join(dir, SEED_MARKER),
    `${JSON.stringify(
      {
        version: DATASET_VERSION,
        seededAt: new Date().toISOString(),
        report,
        dataset: describeDataset(),
      },
      null,
      2,
    )}\n`,
  );
}
