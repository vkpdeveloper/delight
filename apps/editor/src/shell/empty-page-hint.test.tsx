import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EmptyPageHint } from "@/shell/empty-page-hint";

const INSETS = { top: 8, right: 280, bottom: 68, left: 264 };

describe("empty page hint", () => {
  it("says the page is empty and picks the artboard tool", async () => {
    const choose = vi.fn();
    render(
      <EmptyPageHint insets={INSETS} tool="select" onChooseArtboard={choose} />,
    );
    const hint = screen.getByRole("region", { name: "Empty page" });
    expect(hint).toHaveTextContent("This page is empty");
    expect(hint).toHaveTextContent("or press A");
    await userEvent.click(
      screen.getByRole("button", { name: "Add an artboard" }),
    );
    expect(choose).toHaveBeenCalledTimes(1);
  });

  it("says where to click once the artboard tool is picked", () => {
    render(
      <EmptyPageHint
        insets={INSETS}
        tool="artboard"
        onChooseArtboard={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Click to place an artboard" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add an artboard" }),
    ).not.toBeInTheDocument();
  });

  it("keeps clear of the chrome around the canvas", () => {
    const { container } = render(
      <EmptyPageHint
        insets={INSETS}
        tool="select"
        onChooseArtboard={vi.fn()}
      />,
    );
    const frame = container.querySelector<HTMLElement>(
      "[data-empty-page-hint]",
    );
    expect(frame?.style.paddingLeft).toBe("264px");
    expect(frame?.style.paddingRight).toBe("280px");
    expect(frame?.style.paddingBottom).toBe("68px");
  });
});
