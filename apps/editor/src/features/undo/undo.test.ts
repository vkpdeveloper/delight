import { describe, expect, test } from "vitest";
import { amber, color, flush, maya, patchNode, size, World } from "./fixtures";

describe("undo per actor", () => {
  test("a person's undo skips an agent's later edit to another property", async () => {
    const world = new World();
    await world.edit(
      [patchNode("n_card", { set: { fill: color("#222222") } })],
      "Changing fill",
    );
    world.agent([patchNode("n_card", { set: { radius: size(12) } })]);

    const result = await world.controller.undo();

    expect(result).toEqual({ status: "done" });
    const card = world.node("n_card");
    expect(card.props.fill).toEqual(color("#111111"));
    expect(card.props.radius).toEqual(size(12));
  });

  test("a person's undo stops with an explanation when an agent changed the same property later", async () => {
    const world = new World();
    await world.edit(
      [patchNode("n_card", { set: { fill: color("#222222") } })],
      "Changing fill",
    );
    world.agent([patchNode("n_card", { set: { fill: color("#333333") } })]);

    const result = await world.controller.undo();

    expect(result.status).toBe("stopped");
    if (result.status !== "stopped") return;
    expect(result.step.ready).toBe(false);
    expect(result.step.blockedBy).toEqual(amber);
    expect(result.step.explanation).toBe(
      "Can't undo “Changing fill”: Amber Falcon changed fill on the layer Card after it, so undo stops here and keeps their change.",
    );
    expect(world.node("n_card").props.fill).toEqual(color("#333333"));
    // It stays stopped until the conflict is gone.
    expect(world.controller.getSnapshot().stopped?.explanation).toBe(
      result.step.explanation,
    );
    expect(world.controller.getSnapshot().undo?.ready).toBe(false);
  });

  test("an agent's edits never go on the person's stack", async () => {
    const world = new World();
    world.agent([patchNode("n_card", { name: "Agent card" })]);
    expect(world.controller.getSnapshot().undo).toBeUndefined();
    expect(await world.controller.undo()).toEqual({ status: "empty" });
    expect(world.node("n_card").name).toBe("Agent card");
  });

  test("the next undo names the step and its author", async () => {
    const world = new World();
    await world.edit([patchNode("n_card", { name: "Plan" })], "Renaming Card");
    const next = world.controller.getSnapshot().undo;
    expect(next?.title).toBe("Undo: Renaming Card");
    expect(next?.author).toEqual(maya);
    expect(next?.ready).toBe(true);

    world.agent([patchNode("n_card", { name: "Agent plan" })]);
    const blocked = world.controller.getSnapshot().undo;
    expect(blocked?.ready).toBe(false);
    expect(blocked?.blockedBy).toEqual(amber);
  });

  test("redo reapplies, and a new edit clears redo", async () => {
    const world = new World();
    await world.edit(
      [patchNode("n_card", { set: { fill: color("#222222") } })],
      "Changing fill",
    );
    await world.controller.undo();
    expect(world.controller.getSnapshot().redo?.title).toBe(
      "Redo: Changing fill",
    );

    expect(await world.controller.redo()).toEqual({ status: "done" });
    expect(world.node("n_card").props.fill).toEqual(color("#222222"));

    await world.controller.undo();
    await world.edit([patchNode("n_sidebar", { name: "Nav" })], "Renaming");
    expect(world.controller.getSnapshot().redo).toBeUndefined();
  });

  test("a drag is one undo step", async () => {
    const world = new World();
    for (const x of [10, 20, 30]) {
      await world.edit(
        [patchNode("n_card", { set: { x: size(x) } })],
        "Moving Card",
        "drag-1",
      );
      world.now += 400;
    }
    expect(world.node("n_card").props.x).toEqual(size(30));

    await world.controller.undo();

    expect(world.node("n_card").props.x).toBeUndefined();
    expect(await world.controller.undo()).toEqual({ status: "empty" });
  });

  test("a typing session is one step, and a pause starts the next", async () => {
    const world = new World();
    for (const name of ["C", "Ca", "Car"]) {
      await world.edit([patchNode("n_card", { name })], "Renaming Card");
      world.now += 300;
    }
    world.now += 2000;
    await world.edit([patchNode("n_card", { name: "Cart" })], "Renaming Card");

    await world.controller.undo();
    expect(world.node("n_card").name).toBe("Car");
    await world.controller.undo();
    expect(world.node("n_card").name).toBe("Card");
  });

  test("undo steps are bounded", async () => {
    const world = new World({ maxSteps: 3 });
    for (const [index, id] of [
      "n_card",
      "n_sidebar",
      "n_page",
      "n_note",
      "n_title",
    ].entries()) {
      await world.edit(
        [patchNode(id, { name: `Name ${index}` })],
        `Rename ${index}`,
      );
    }
    let undone = 0;
    while ((await world.controller.undo()).status === "done") undone += 1;
    expect(undone).toBe(3);
    expect(world.node("n_card").name).toBe("Name 0");
    expect(world.node("n_title").name).toBe("Title");
  });

  test("undoing a delete brings the layer and what was inside back in place", async () => {
    const world = new World();
    await world.edit(
      [{ op: "deleteNodes", nodeIds: ["n_card"] }],
      "Deleting Card",
    );
    expect(world.project.node("n_card")).toBeUndefined();

    expect(await world.controller.undo()).toEqual({ status: "done" });

    const card = world.node("n_card");
    const title = world.node("n_title");
    expect(card.parentId).toBe("n_page");
    expect(card.order < world.node("n_sidebar").order).toBe(true);
    expect(card.props.fill).toEqual(color("#111111"));
    expect(title.parentId).toBe("n_card");
    expect(title.visible).toBe(false);
  });

  test("undoing a page delete brings back its artboards and layers", async () => {
    const world = new World();
    await world.edit(
      [{ op: "deletePage", pageId: "pg_archive" }],
      "Deleting Archive",
    );
    expect(world.project.world.pages.map((page) => page.name)).toEqual([
      "Home",
    ]);

    expect(await world.controller.undo()).toEqual({ status: "done" });

    const pages = [...world.project.world.pages].sort((a, b) =>
      a.order < b.order ? -1 : 1,
    );
    expect(pages.map((page) => page.name)).toEqual(["Home", "Archive"]);
    expect(world.project.world.artboards.get("ab_old")?.pageId).toBe(
      "pg_archive",
    );
    expect(world.node("n_note").artboardId).toBe("ab_old");
  });

  test("undoing an insert stops when someone put something inside it", async () => {
    const world = new World();
    await world.edit(
      [
        {
          op: "insertNodes",
          parent: { artboardId: "ab_desktop", nodeId: "n_card" },
          position: { kind: "end" },
          nodes: [{ id: "n_badge", kind: "frame", name: "Badge", props: {} }],
        },
      ],
      "Adding Badge",
    );
    world.agent([
      {
        op: "insertNodes",
        parent: { artboardId: "ab_desktop", nodeId: "n_badge" },
        position: { kind: "end" },
        nodes: [{ id: "n_dot", kind: "frame", name: "Dot", props: {} }],
      },
    ]);

    const result = await world.controller.undo();

    expect(result.status).toBe("stopped");
    if (result.status !== "stopped") return;
    expect(result.step.explanation).toContain(
      "Amber Falcon added the layer Dot inside the layer Badge",
    );
    expect(world.node("n_badge").name).toBe("Badge");
  });

  test("undoing an insert removes it", async () => {
    const world = new World();
    await world.edit(
      [
        {
          op: "insertNodes",
          parent: { artboardId: "ab_desktop", nodeId: "n_card" },
          position: { kind: "end" },
          nodes: [
            { id: "n_badge", kind: "frame", name: "Badge", props: {} },
            {
              id: "n_dot",
              parentId: "n_badge",
              kind: "frame",
              name: "Dot",
              props: {},
            },
          ],
        },
      ],
      "Adding Badge",
    );
    await world.controller.undo();
    expect(world.project.node("n_badge")).toBeUndefined();
    expect(world.project.node("n_dot")).toBeUndefined();
  });

  test("undoing a move puts the layer back at its old place", async () => {
    const world = new World();
    await world.edit(
      [
        {
          op: "moveNodes",
          nodeIds: ["n_sidebar"],
          parent: { artboardId: "ab_desktop", nodeId: "n_page" },
          position: { kind: "start" },
        },
      ],
      "Moving Sidebar",
    );
    expect(world.node("n_sidebar").order < world.node("n_card").order).toBe(
      true,
    );

    await world.controller.undo();

    expect(world.node("n_sidebar").order > world.node("n_card").order).toBe(
      true,
    );
  });

  test("undo opens and locks again an artboard and a layer someone locked", async () => {
    const world = new World();
    await world.edit([patchNode("n_card", { name: "Plan" })], "Renaming Card");
    world.agent([patchNode("n_card", { locked: true })]);
    world.agent([
      { op: "updateArtboard", artboardId: "ab_desktop", locked: true },
    ]);

    expect(await world.controller.undo()).toEqual({ status: "done" });

    expect(world.node("n_card").name).toBe("Card");
    expect(world.node("n_card").locked).toBe(true);
    expect(world.project.world.artboards.get("ab_desktop")?.locked).toBe(true);
  });

  test("a write that fails records nothing", async () => {
    const world = new World();
    world.agent([
      { op: "updateArtboard", artboardId: "ab_desktop", locked: true },
    ]);
    await world.edit([patchNode("n_card", { name: "Plan" })], "Renaming Card");
    await flush();
    expect(world.controller.getSnapshot().undo).toBeUndefined();
  });

  test("a restored checkpoint clears undo and redo", async () => {
    const world = new World();
    await world.edit([patchNode("n_card", { name: "Plan" })], "Renaming Card");
    world.controller.reset();
    expect(world.controller.getSnapshot().undo).toBeUndefined();
    expect(await world.controller.undo()).toEqual({ status: "empty" });
  });

  test("undo sends one labeled write", async () => {
    const world = new World();
    await world.edit([patchNode("n_card", { name: "Plan" })], "Renaming Card");
    await world.controller.undo();
    expect(world.sent.at(-1)?.label).toBe("Undo: Renaming Card");
    expect(world.sent.at(-1)?.ops).toEqual([
      patchNode("n_card", { name: "Card" }),
    ]);
  });
});
