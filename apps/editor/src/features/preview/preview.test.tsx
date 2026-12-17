import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  billingSource,
  COLOR,
  COMPACT,
  DARK,
  DENSITY,
  IDS,
  LIGHT,
} from "./fixtures";
import { PreviewStage, type PreviewStageProps } from "./preview-stage";
import { loadTailwindFromDisk } from "./test-tailwind";
import type { PreviewExample, TailwindSourceLoader } from "./types";

/** Keeps styles loading, so behavior tests never wait on the compiler. */
const neverLoads: TailwindSourceLoader = () => new Promise(() => {});

afterEach(() => cleanup());

function setup(props: Partial<PreviewStageProps> = {}) {
  const source = props.source ?? billingSource();
  const result = render(
    <PreviewStage source={source} loadTailwind={neverLoads} {...props} />,
  );
  const frame = result.container.querySelector("iframe");
  const doc = frame?.contentDocument;
  if (!frame || !doc) throw new Error("The preview frame did not render.");
  const design = within(doc.body);
  const nodeElement = (id: string) => {
    const element = doc.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    if (!element) throw new Error(`Node ${id} is not rendered.`);
    return element;
  };
  const active = () => {
    const element = doc.activeElement;
    if (!element) throw new Error("Nothing has focus.");
    return element;
  };
  const style = (kind: string) =>
    doc.head.querySelector(`style[data-delight="${kind}"]`)?.textContent ?? "";
  return { ...result, source, frame, doc, design, nodeElement, active, style };
}

function toPreview() {
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
}

function toEdit() {
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
}

describe("PreviewStage", () => {
  it("draws the artboard's visible nodes as real elements", () => {
    const { design, doc } = setup();
    expect(design.getByRole("heading", { name: "Billing" })).toBeTruthy();
    expect(design.getByRole("textbox", { name: "Billing email" })).toBeTruthy();
    expect(design.getByRole("button", { name: "Save changes" })).toBeTruthy();
    expect(doc.querySelector(`[data-node-id="${IDS.hidden}"]`)).toBeNull();
    expect(
      design.getByRole("button", { name: "Save changes" }).className,
    ).toContain("bg-primary");
  });

  it("keeps the selection visible after entering Preview and returning", () => {
    const onSelectionChange = vi.fn();
    const { nodeElement, style } = setup({ onSelectionChange });

    fireEvent.pointerDown(nodeElement(IDS.heading));
    expect(onSelectionChange).toHaveBeenLastCalledWith([IDS.heading]);
    expect(nodeElement(IDS.heading).hasAttribute("data-delight-selected")).toBe(
      true,
    );
    expect(style("chrome")).toContain("outline: 2px solid #5452D1");

    toPreview();
    expect(nodeElement(IDS.heading).hasAttribute("data-delight-selected")).toBe(
      false,
    );
    expect(style("chrome")).toBe("");

    toEdit();
    expect(nodeElement(IDS.heading).hasAttribute("data-delight-selected")).toBe(
      true,
    );
    expect(style("chrome")).toContain("[data-delight-selected]");
  });

  it("returns focus to the trigger when a dialog opened in Preview closes", () => {
    const { design, active } = setup({ defaultMode: "preview" });
    const trigger = design.getByRole("button", { name: "Cancel plan" });

    trigger.focus();
    fireEvent.click(trigger);
    const dialog = design.getByRole("dialog", { name: "Cancel plan?" });
    expect(dialog.contains(active())).toBe(true);

    fireEvent.keyDown(active(), { key: "Escape" });
    expect(design.queryByRole("dialog")).toBeNull();
    expect(active()).toBe(trigger);

    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(design.getByRole("button", { name: "Keep plan" }));
    expect(design.queryByRole("dialog")).toBeNull();
    expect(active()).toBe(trigger);
  });

  it("keeps Tab inside an open dialog", () => {
    const { design, active } = setup({ defaultMode: "preview" });
    const trigger = design.getByRole("button", { name: "Cancel plan" });
    trigger.focus();
    fireEvent.click(trigger);

    const close = design.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab" });
    expect(active()).toBe(design.getByRole("button", { name: "Keep plan" }));

    fireEvent.keyDown(active(), { key: "Tab", shiftKey: true });
    expect(active()).toBe(close);
  });

  it("previews at 390 px without changing the artboard's saved width", () => {
    const onConditionsChange = vi.fn();
    const { frame, source } = setup({
      defaultMode: "preview",
      onConditionsChange,
    });
    expect(frame.style.width).toBe("1440px");

    fireEvent.click(screen.getByRole("button", { name: "390 px" }));
    expect(frame.style.width).toBe("390px");
    expect(onConditionsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 390 }),
    );
    expect(source.artboard.width).toBe(1440);

    toEdit();
    expect(frame.style.width).toBe("1440px");
    expect(source.artboard.width).toBe(1440);
  });

  it("takes a custom preview width and keeps it within bounds", () => {
    setup({ defaultMode: "preview" });
    const input = screen.getByRole("spinbutton", {
      name: "Custom width in pixels",
    });
    fireEvent.change(input, { target: { value: "820" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const frame = document.querySelector("iframe");
    expect(frame?.style.width).toBe("820px");

    const next = screen.getByRole("spinbutton", {
      name: "Custom width in pixels",
    });
    fireEvent.change(next, { target: { value: "12" } });
    fireEvent.blur(next);
    expect(frame?.style.width).toBe("240px");
  });

  it("keeps the design from reacting in edit mode", () => {
    const onSelectionChange = vi.fn();
    const { design, nodeElement } = setup({ onSelectionChange });
    const trigger = design.getByRole("button", { name: "Cancel plan" });

    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(design.queryByRole("dialog")).toBeNull();
    expect(onSelectionChange).toHaveBeenLastCalledWith([IDS.dialogTrigger]);

    fireEvent.pointerDown(nodeElement(IDS.form), { shiftKey: true });
    expect(onSelectionChange).toHaveBeenLastCalledWith([
      IDS.dialogTrigger,
      IDS.form,
    ]);
  });

  it("resets preview state on exit", () => {
    const { design } = setup({ defaultMode: "preview" });
    fireEvent.change(design.getByRole("textbox", { name: "Billing email" }), {
      target: { value: "ap@acme.test" },
    });
    expect(
      (
        design.getByRole("textbox", {
          name: "Billing email",
        }) as HTMLInputElement
      ).value,
    ).toBe("ap@acme.test");
    const trigger = design.getByRole("button", { name: "Cancel plan" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(design.getByRole("dialog")).toBeTruthy();

    toEdit();
    toPreview();
    expect(
      (
        design.getByRole("textbox", {
          name: "Billing email",
        }) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(design.queryByRole("dialog")).toBeNull();
  });

  it("saves a preview state as an example and opens it again", () => {
    const onSaveExample = vi.fn<(example: PreviewExample) => void>();
    const first = setup({ defaultMode: "preview", onSaveExample });
    fireEvent.click(screen.getByRole("button", { name: "390 px" }));
    fireEvent.change(
      first.design.getByRole("textbox", { name: "Billing email" }),
      { target: { value: "ap@acme.test" } },
    );
    const trigger = first.design.getByRole("button", { name: "Cancel plan" });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Save as example" }));

    expect(onSaveExample).toHaveBeenCalledTimes(1);
    const example = onSaveExample.mock.calls[0]?.[0];
    if (!example) throw new Error("No example was saved.");
    expect(example.artboardId).toBe(first.source.artboard.id);
    expect(example.width).toBe(390);
    expect(example.modes[COLOR]).toBe(LIGHT);
    expect(example.state.controls[IDS.email]?.value).toBe("ap@acme.test");
    expect(example.state.controls[IDS.dialog]?.open).toBe(true);
    expect(screen.getByText("Saved Billing example 1")).toBeTruthy();
    cleanup();

    const again = setup({ defaultMode: "preview", example });
    expect(again.frame.style.width).toBe("390px");
    expect(again.design.getByRole("dialog")).toBeTruthy();
    expect(
      (
        again.design.getByRole("textbox", {
          name: "Billing email",
        }) as HTMLInputElement
      ).value,
    ).toBe("ap@acme.test");
  });

  it("switches modes for the preview without changing the artboard's modes", () => {
    const onConditionsChange = vi.fn();
    const { source, style } = setup({
      defaultMode: "preview",
      onConditionsChange,
    });
    expect(style("tokens")).toContain("--primary: #4F46E5;");
    expect(style("tokens")).toContain("--space-card: 24px;");

    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    fireEvent.click(screen.getByRole("button", { name: "Compact" }));
    expect(style("tokens")).toContain("--primary: #A5B4FC;");
    expect(style("tokens")).toContain("--space-card: 12px;");
    expect(onConditionsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ modes: { [COLOR]: DARK, [DENSITY]: COMPACT } }),
    );
    expect(source.artboard.modes).toEqual({});

    toEdit();
    expect(style("tokens")).toContain("--primary: #4F46E5;");
  });

  it("lets keyboard focus into the design only in Preview", () => {
    const { frame } = setup();
    expect(frame.tabIndex).toBe(-1);
    toPreview();
    expect(frame.tabIndex).toBe(0);
  });

  it("compiles the Tailwind classes the design uses", async () => {
    const { style } = setup({ loadTailwind: loadTailwindFromDisk });
    await waitFor(
      () => expect(style("tailwind")).toContain("padding-top: 32px"),
      {
        timeout: 10_000,
      },
    );
    expect(style("tailwind")).toContain("var(--space-card)");
    await act(async () => {});
  });
});
