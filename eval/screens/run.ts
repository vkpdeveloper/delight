// The run the screenshots are of, from the variables screens.sh sets.

import { mkdirSync, readFileSync } from "node:fs";

function required(name: string): string {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by eval/scripts/screens.sh
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run eval/scripts/screens.sh.`);
  return value;
}

export interface Summary {
  agents: {
    id: string;
    displayName: string;
    clientKind?: string;
    model?: string;
    reasoningEffort?: string;
  }[];
  completion: { billingArtboards: { id: string; name: string; link: string }[] };
}

export const run = {
  url: required("EVAL_URL"),
  projectId: required("EVAL_PROJECT"),
  pageId: required("EVAL_PAGE"),
  shots: required("EVAL_SHOTS"),
  model: required("EVAL_MODEL"),
  effort: required("EVAL_EFFORT"),
  summary(): Summary {
    return JSON.parse(readFileSync(required("EVAL_SUMMARY"), "utf8")) as Summary;
  },
  shot(name: string): string {
    mkdirSync(this.shots, { recursive: true });
    return `${this.shots}/${name}.png`;
  },
};
