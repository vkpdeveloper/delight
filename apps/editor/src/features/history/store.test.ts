import { describe, expect, it, vi } from "vitest";
import {
  BILLING_APPROVED,
  fakeApi,
  fakeHost,
  PAGE_ID,
  restorePlan,
  staleGeneration,
} from "./fixtures";
import { createdArtboard, createHistoryController, formatBytes } from "./store";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("history controller", () => {
  it("lists versions and saves a named one at the top", async () => {
    const { host } = fakeHost();
    const controller = createHistoryController(host);
    await controller.refresh();
    expect(controller.getState().checkpoints.map((c) => c.name)).toEqual([
      "Billing approved",
      "First draft",
    ]);
    expect(await controller.save("  Compact layout ", "Tighter rows")).toBe(
      true,
    );
    expect(controller.getState().checkpoints[0]?.name).toBe("Compact layout");
    expect(host.api.save).toHaveBeenCalledWith(host.projectId, {
      name: "Compact layout",
      note: "Tighter rows",
    });
    expect(host.notify).toHaveBeenCalledWith("Saved Compact layout");
  });

  it("won't save a version without a name", async () => {
    const { host } = fakeHost();
    const controller = createHistoryController(host);
    expect(await controller.save("   ")).toBe(false);
    expect(controller.getState().saveMessage).toBe("Name the version first.");
    expect(host.api.save).not.toHaveBeenCalled();
  });

  it("opens a version read-only and compares it with the current design", async () => {
    const { host } = fakeHost();
    const controller = createHistoryController(host);
    controller.open(BILLING_APPROVED);
    expect(controller.getState().view).toEqual({
      kind: "checkpoint",
      checkpointId: BILLING_APPROVED,
    });
    await tick();
    expect(controller.getState().contents.get(BILLING_APPROVED)?.status).toBe(
      "ready",
    );
    controller.compare(BILLING_APPROVED);
    await tick();
    const state = controller.getState();
    expect(state.comparison?.status).toBe("ready");
    expect(host.api.compare).toHaveBeenCalledWith(
      host.projectId,
      { kind: "checkpoint", checkpointId: BILLING_APPROVED },
      { kind: "current" },
    );
    expect(host.watchArtboards).toHaveBeenCalled();
    // The saved content is read once, however often the version is shown.
    expect(host.api.content).toHaveBeenCalledTimes(1);
    controller.back();
    expect(controller.getState().view).toEqual({ kind: "current" });
  });

  it("restores with the plan's generation and returns to the current design", async () => {
    const { host } = fakeHost();
    const controller = createHistoryController(host);
    await controller.refresh();
    controller.open(BILLING_APPROVED);
    controller.startRestore(BILLING_APPROVED);
    await tick();
    expect(controller.getState().restore?.plan).toEqual(restorePlan);
    expect(await controller.confirmRestore()).toBe(true);
    expect(host.api.restore).toHaveBeenCalledWith(
      host.projectId,
      BILLING_APPROVED,
      1,
    );
    expect(controller.getState().restore).toBeNull();
    expect(controller.getState().view.kind).toBe("current");
  });

  it("plans again when someone restored first", async () => {
    const api = fakeApi();
    vi.mocked(api.restore).mockRejectedValueOnce(staleGeneration());
    vi.mocked(api.planRestore)
      .mockResolvedValueOnce(restorePlan)
      .mockResolvedValueOnce({ ...restorePlan, expectedGeneration: 2 });
    const { host } = fakeHost(api);
    const controller = createHistoryController(host);
    controller.startRestore(BILLING_APPROVED);
    await tick();
    expect(await controller.confirmRestore()).toBe(false);
    const restore = controller.getState().restore;
    expect(restore?.status).toBe("ready");
    expect(restore?.plan?.expectedGeneration).toBe(2);
    expect(restore?.replanned).toBe(true);
  });

  it("follows a restore made elsewhere while looking back", async () => {
    const { host, restoreElsewhere } = fakeHost();
    const controller = createHistoryController(host);
    const detach = controller.attach();
    controller.open(BILLING_APPROVED);
    controller.startRestore(BILLING_APPROVED);
    await tick();
    restoreElsewhere();
    await tick();
    expect(host.api.planRestore).toHaveBeenCalledTimes(2);
    expect(controller.getState().restore?.replanned).toBe(true);
    controller.cancelRestore();
    restoreElsewhere();
    expect(controller.getState().restoredElsewhere).toBe(true);
    detach();
  });

  it("brings one artboard back as a copy and opens it", async () => {
    const { host } = fakeHost();
    const controller = createHistoryController(host);
    controller.startRecover(BILLING_APPROVED, "ab_billing01");
    await tick();
    expect(controller.getState().recover?.pageId).toBe(PAGE_ID);
    controller.updateRecover({ mode: "preserveAppearance" });
    expect(await controller.confirmRecover()).toBe(true);
    expect(host.api.recover).toHaveBeenCalledWith(
      host.projectId,
      expect.objectContaining({
        checkpointId: BILLING_APPROVED,
        artboardId: "ab_billing01",
        pageId: PAGE_ID,
        mode: "preserveAppearance",
        expect: expect.objectContaining({ generation: 1, document: 14 }),
      }),
    );
    expect(host.openArtboard).toHaveBeenCalledWith("ab_copy00001", PAGE_ID);
  });

  it("deletes a version and says what it freed", async () => {
    const { host } = fakeHost();
    const controller = createHistoryController(host);
    await controller.refresh();
    expect(await controller.remove(BILLING_APPROVED)).toBe(true);
    expect(controller.getState().checkpoints.map((c) => c.id)).not.toContain(
      BILLING_APPROVED,
    );
    expect(host.notify).toHaveBeenCalledWith(
      "Deleted the version and freed 47 KB.",
    );
  });

  it("formats sizes and finds created artboards", () => {
    expect(formatBytes(512)).toBe("512 bytes");
    expect(formatBytes(2_400_000)).toBe("2.3 MB");
    expect(
      createdArtboard({
        created: [
          { kind: "node", id: "n_000000001" },
          { kind: "artboard", id: "ab_copy00001" },
        ],
      } as never),
    ).toBe("ab_copy00001");
  });
});
