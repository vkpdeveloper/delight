import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { standInData } from "@/data/stand-in";
import { LayersPanel } from "@/panels/layers-panel";
import { EditorProvider } from "@/shell/context";

function renderPanel(layerQuery = "") {
  return render(
    <EditorProvider data={standInData} initialState={{ layerQuery }}>
      <LayersPanel idPrefix="test" />
    </EditorProvider>,
  );
}

afterEach(cleanup);

describe("stand-in LayersPanel search", () => {
  it("opens from the Layers header and takes focus", () => {
    renderPanel();
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Find layers" }));
    expect(
      screen.getByRole("searchbox", { name: "Find layers" }),
    ).toHaveFocus();
  });

  it("mounts open without taking focus when a query is already set", () => {
    renderPanel("he");
    const search = screen.getByRole("searchbox", { name: "Find layers" });
    expect(search).toHaveValue("he");
    expect(search).not.toHaveFocus();
  });

  it("Escape clears first and keeps the field, then folds it", () => {
    renderPanel("he");
    const search = screen.getByRole("searchbox", { name: "Find layers" });
    search.focus();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(search.isConnected).toBe(true);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});
