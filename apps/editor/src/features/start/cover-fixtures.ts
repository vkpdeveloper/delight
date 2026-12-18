// The cover a project shows on the projects home in tests: the Billing
// artboard from the preview fixtures. Kept apart from `fixtures.ts`, which
// the model tests use without the schemas these need.

import { billingSource } from "@/features/preview/fixtures";
import type { CoverData } from "./types";

export function coverFixture(revision = "1.42.3"): CoverData {
  const source = billingSource();
  return {
    projectId: "prj_atom0000001",
    revision,
    artboard: source.artboard,
    nodes: [...source.nodes],
    library: source.library,
  };
}
