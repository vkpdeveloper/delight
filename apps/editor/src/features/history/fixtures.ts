// Test data for version history: a project with a Billing artboard, two
// saved versions (one by a Codex agent, one by a person), and an in-memory
// API and host that record what the feature asked for. Only tests import
// this file.

import type {
  Checkpoint,
  CheckpointId,
  Comparison,
  Generation,
  Project,
  RestorePlan,
  WriteResult,
} from "@delight/protocol";
import { vi } from "vitest";
import {
  amberFalcon,
  cobaltHeron,
  mayaChen,
} from "@/features/presence/fixtures";
import {
  billingArtboard,
  billingLibrary,
  billingNodes,
} from "@/features/preview/fixtures";
import { type HistoryApi, HistoryError } from "./api";
import type { CheckpointContent, CurrentDesign, HistoryHost } from "./types";

export const PROJECT_ID = "prj_history001";
export const PAGE_ID = "pg_settings01";
export const BILLING_APPROVED = "cp_billing01";
export const FIRST_DRAFT = "cp_draft0001";

const artboard = billingArtboard({ pageId: PAGE_ID });

export const billingApproved: Checkpoint = {
  id: BILLING_APPROVED,
  name: "Billing approved",
  note: "Signed off by finance",
  author: amberFalcon,
  createdAt: "2026-12-17T21:58:00Z",
  generation: 1,
  documentRevision: 12,
  libraryRevision: 4,
  changedArtboards: [artboard.id],
  automatic: false,
  bytes: 48_213,
};

export const firstDraft: Checkpoint = {
  id: FIRST_DRAFT,
  name: "First draft",
  note: "",
  author: mayaChen,
  createdAt: "2026-12-17T20:10:00Z",
  generation: 1,
  documentRevision: 3,
  libraryRevision: 2,
  changedArtboards: [],
  automatic: false,
  bytes: 2_400_000,
};

const project: Project = {
  id: PROJECT_ID,
  name: "Atom",
  formatVersion: 1,
  generation: 1,
  documentRevision: 12,
  libraryRevision: 4,
  createdAt: "2026-12-17T20:00:00Z",
  updatedAt: "2026-12-17T22:00:00Z",
};

export function savedContent(
  checkpoint: Checkpoint = billingApproved,
): CheckpointContent {
  return {
    checkpoint,
    project,
    pages: [{ id: PAGE_ID, name: "Settings", order: "a0" }],
    artboards: [{ artboard, nodes: billingNodes() }],
    library: billingLibrary(),
  };
}

export function currentDesign(generation: Generation = 1): CurrentDesign {
  const library = billingLibrary();
  const nodes = billingNodes();
  return {
    pages: [{ id: PAGE_ID, name: "Settings", order: "a0" }],
    artboards: [artboard],
    nodesOf: (id) => (id === artboard.id ? nodes : undefined),
    library,
    generation,
    documentRevision: 14,
    libraryRevision: 4,
  };
}

export const restorePlan: RestorePlan = {
  checkpointId: BILLING_APPROVED,
  activeEditors: [amberFalcon, cobaltHeron],
  affectedArtboards: [artboard.id],
  expectedGeneration: 1,
};

export function writeResult(created: WriteResult["created"] = []): WriteResult {
  return {
    projectId: PROJECT_ID,
    operationId: "op_000000000001",
    actorId: mayaChen.id,
    generation: 2,
    documentRevision: 15,
    libraryRevision: 4,
    artboards: {},
    created,
    checks: { status: "passed" } as unknown as WriteResult["checks"],
    replayed: false,
    link: `/p/${PROJECT_ID}`,
  };
}

/** An in-memory API whose every method is a spy. */
export function fakeApi(overrides: Partial<HistoryApi> = {}) {
  const comparison: Comparison = {
    from: { kind: "checkpoint", checkpointId: BILLING_APPROVED },
    to: { kind: "current" },
    artboards: [
      {
        artboardId: artboard.id,
        name: artboard.name,
        pageId: PAGE_ID,
        change: "changed",
      },
    ],
    components: ["cmp_button001"],
    variables: [],
  };
  const api = {
    list: vi.fn(async () => [billingApproved, firstDraft]),
    save: vi.fn(
      async (_project: string, request: { name: string; note?: string }) => ({
        checkpoint: {
          ...billingApproved,
          id: "cp_newsave01",
          name: request.name,
          note: request.note ?? "",
          author: mayaChen,
        },
      }),
    ),
    compare: vi.fn(async () => comparison),
    planRestore: vi.fn(async () => restorePlan),
    restore: vi.fn(async () => writeResult()),
    recover: vi.fn(async () =>
      writeResult([{ kind: "artboard", id: "ab_copy00001" }]),
    ),
    remove: vi.fn(async () => 48_213),
    content: vi.fn(async (_project: string, id: CheckpointId) =>
      savedContent(id === FIRST_DRAFT ? firstDraft : billingApproved),
    ),
    ...overrides,
  } satisfies HistoryApi;
  return api;
}

export function staleGeneration(): HistoryError {
  return new HistoryError({
    code: "stale_generation",
    message: "Someone restored a checkpoint first.",
  });
}

/** A host over a fixed current design, with a generation you can bump. */
export function fakeHost(api: HistoryApi = fakeApi()) {
  let design = currentDesign();
  const changeListeners = new Set<() => void>();
  const generationListeners = new Set<() => void>();
  const host = {
    projectId: PROJECT_ID,
    api,
    current: () => design,
    subscribe: (listener: () => void) => {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
    onGenerationChanged: (listener: () => void) => {
      generationListeners.add(listener);
      return () => {
        generationListeners.delete(listener);
      };
    },
    watchArtboards: vi.fn(),
    notify: vi.fn(),
    openArtboard: vi.fn(),
  } satisfies HistoryHost;
  return {
    host,
    /** Someone restored a version: the generation moves on. */
    restoreElsewhere() {
      design = currentDesign(design.generation + 1);
      for (const listener of changeListeners) listener();
      for (const listener of generationListeners) listener();
    },
  };
}
