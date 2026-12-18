// Scenario 5, collaboration: an agent commits an insert and loses its
// connection before it hears back, reconnects and retries; two agents then
// race to change that node, and the person reopens the editor. There is one
// inserted node, exactly one of the two changes was accepted, and the other
// agent got an explanation it can recover from.

import { expect, test } from "@playwright/test";
import {
  errorCode,
  McpAgent,
  newId,
  str,
  ToolError,
  tester,
} from "./support/agent";
import { guardSuite, mustHold } from "./support/blockers";
import { contentOf, insertOp, textNode } from "./support/design";
import { Instance } from "./support/server";
import { ATOM, canvasNode, openEditor } from "./support/ui";

guardSuite();

test("5 collaboration: retry after a lost reply, race on one node, reopen", async ({
  page,
}) => {
  const server = await Instance.start();
  try {
    const project = ATOM.project;
    const first = await McpAgent.pair(server, tester("First Writer"));
    const second = await McpAgent.pair(server, tester("Second Writer"));
    await first.context(project);
    await second.context(project);

    await openEditor(page, server, {
      pageId: ATOM.page,
      artboardId: ATOM.billing,
    });

    // The insert commits; its reply is lost with the connection.
    const nodeId = newId("n");
    const operationId = newId("op");
    const ops = [
      insertOp(ATOM.billing, ATOM.billingMain, [
        textNode(nodeId, "Invoice note", "Invoices go out on the 1st."),
      ]),
    ];
    const expectInsert = await first.expect(project, {
      artboards: [ATOM.billing],
    });
    const committed = await first.write(
      project,
      expectInsert,
      ops,
      "Add an invoice note",
      operationId,
    );
    await first.connect();
    await first.context(project);

    // The retry sends the same operation again and is told it already landed.
    const retried = await first.write(
      project,
      expectInsert,
      ops,
      "Add an invoice note",
      operationId,
    );
    expect(retried.replayed).toBe(true);
    expect(retried.artboards[ATOM.billing]).toBe(
      committed.artboards[ATOM.billing],
    );
    const inserted = (await first.readNodes(project, ATOM.billing)).filter(
      (node) => node.id === nodeId,
    );
    mustHold(
      inserted.length === 1,
      "lost acknowledged edit",
      `The acknowledged insert is there ${inserted.length} times.`,
    );
    await expect(page.locator(`[data-node-id="${nodeId}"]`)).toHaveCount(1);

    // Both agents read the same revision, then race to change the node.
    const firstExpect = await first.expect(project, {
      artboards: [ATOM.billing],
    });
    const secondExpect = await second.expect(project, {
      artboards: [ATOM.billing],
    });
    expect(secondExpect).toEqual(firstExpect);
    const raceIds = [newId("op"), newId("op")];
    const words = ["Invoices go out on the 2nd.", "Invoices go out monthly."];
    const outcomes = await Promise.allSettled([
      first.write(
        project,
        firstExpect,
        [{ op: "patchNode", nodeId, set: { content: str(words[0] ?? "") } }],
        "Move invoices to the 2nd",
        raceIds[0],
      ),
      second.write(
        project,
        secondExpect,
        [{ op: "patchNode", nodeId, set: { content: str(words[1] ?? "") } }],
        "Send invoices monthly",
        raceIds[1],
      ),
    ]);
    const accepted = outcomes.filter((o) => o.status === "fulfilled");
    const refused = outcomes.filter(
      (o): o is PromiseRejectedResult => o.status === "rejected",
    );
    expect(accepted, "exactly one change accepted").toHaveLength(1);
    expect(refused).toHaveLength(1);
    const winner = outcomes.findIndex((o) => o.status === "fulfilled");
    const loser = winner === 0 ? second : first;

    // The refusal says what happened and what to do next.
    const reason = refused[0]?.reason;
    expect(reason).toBeInstanceOf(ToolError);
    expect(["stale_revision", "conflict"]).toContain(errorCode(reason));
    const body = (reason as ToolError).body;
    expect(body.message ?? "").not.toBe("");
    expect(body.nextAction ?? "", "a next step for the refused agent").not.toBe(
      "",
    );

    // History has exactly one of the two changes.
    const history = await first.history(project);
    const landed = history.filter((entry) =>
      raceIds.includes(entry.operationId),
    );
    expect(landed).toHaveLength(1);
    expect(landed[0]?.operationId).toBe(raceIds[winner]);

    // The refused agent recovers by reading again and trying again.
    await loser.commit(
      project,
      { artboards: [ATOM.billing] },
      [{ op: "patchNode", nodeId, set: { content: str("Invoices: see terms.") } }],
      "Point invoices at the terms",
    );

    // The person reopens: one node, with the last accepted words.
    await page.reload();
    await expect(canvasNode(page, nodeId)).toHaveText("Invoices: see terms.");
    await expect(page.locator(`[data-node-id="${nodeId}"]`)).toHaveCount(1);
    const final = await first.node(project, ATOM.billing, nodeId);
    expect(contentOf(final)).toBe("Invoices: see terms.");
  } finally {
    await server.stop();
  }
});
