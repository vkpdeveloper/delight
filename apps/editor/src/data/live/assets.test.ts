import type { AssetId, CheckpointId } from "@delight/protocol";
import { describe, expect, test } from "vitest";
import { assetPath } from "./assets";

describe("assetPath", () => {
  const asset = "ast_logo00001" as AssetId;

  test("points at the current library's asset route", () => {
    expect(assetPath("prj_atom0000001", asset)).toBe(
      "/api/assets/prj_atom0000001/ast_logo00001",
    );
  });

  test("points at a checkpoint's asset when given one", () => {
    const saved = "chk_saved00001" as CheckpointId;
    expect(assetPath("prj_atom0000001", asset, saved)).toBe(
      "/api/assets/prj_atom0000001/checkpoints/chk_saved00001/ast_logo00001",
    );
  });
});
