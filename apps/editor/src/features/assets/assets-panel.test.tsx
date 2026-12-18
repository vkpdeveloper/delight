import type { Asset } from "@delight/protocol";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureLibrary } from "@/features/library/fixtures";
import type { LibraryWriteRequest } from "@/features/library/types";
import { fixtureResult } from "@/features/tokens/fixtures";
import { AssetsPanel } from "./assets-panel";
import type { UploadAsset } from "./types";

afterEach(cleanup);

const logo: Asset = {
  id: "ast_logoupload",
  name: "Logo",
  kind: "image",
  mime: "image/png",
  sha256: "e".repeat(64),
  bytes: 2_048,
  width: 256,
  height: 256,
  license: "redistributable",
};

function setup(upload: UploadAsset = vi.fn(async () => logo)) {
  const write = vi.fn(async (request: LibraryWriteRequest) =>
    fixtureResult(request),
  );
  render(
    <AssetsPanel
      library={fixtureLibrary()}
      write={write}
      upload={upload}
      assetUrl={(asset) => `/assets/${asset.sha256}`}
    />,
  );
  return { write, upload };
}

function chooseFiles(...names: string[]) {
  const files = names.map(
    (name) => new File(["x"], name, { type: "image/png" }),
  );
  fireEvent.change(screen.getByLabelText("Upload images or fonts"), {
    target: { files },
  });
}

describe("AssetsPanel", () => {
  it("lists images and fonts with restricted and missing flags and fallbacks", () => {
    setup();
    const images = screen.getByRole("list", { name: "Images" });
    expect(within(images).getByText("Hero photo")).toBeTruthy();
    expect(within(images).getByText("1600 × 900 · 471 KB")).toBeTruthy();

    const fonts = screen.getByRole("list", { name: "Fonts" });
    const items = within(fonts).getAllByRole("listitem");
    const atlas = items.find((item) =>
      item.textContent?.includes("Atlas Grotesk"),
    );
    expect(atlas?.textContent).toContain("Restricted");
    expect(atlas?.textContent).toContain("exports use Inter");
    expect(atlas?.textContent).toContain("font.brand");
    const halcyon = items.find((item) =>
      item.textContent?.includes("Halcyon Serif"),
    );
    expect(halcyon?.textContent).toContain("Missing");
    expect(halcyon?.textContent).toContain("font.display");
    const mystery = items.find((item) =>
      item.textContent?.includes("Mystery Sans"),
    );
    expect(mystery?.textContent).toContain("License unknown");
    const inter = items.find((item) =>
      item.textContent?.includes("Embedded in exports."),
    );
    expect(inter?.textContent).not.toContain("Restricted");
  });

  it("uploads a file and registers it with one addAsset op", async () => {
    const { write, upload } = setup();
    chooseFiles("logo.png");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[0]).toMatchObject({
      dryRun: false,
      ops: [{ op: "addAsset", asset: logo }],
    });
    expect(await screen.findByText("Added Logo.")).toBeTruthy();
  });

  it("skips a file whose content is already in the library", async () => {
    const hero = fixtureLibrary().assets[0];
    const upload = vi.fn(async () => ({
      ...(hero as Asset),
      id: "ast_reupload01",
    }));
    const { write } = setup(upload);
    chooseFiles("hero-copy.jpg");
    expect(
      await screen.findByText(
        "hero-copy.jpg is already in the library as Hero photo.",
      ),
    ).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });

  it("shows a failed upload by file name", async () => {
    const upload = vi.fn(async () => {
      throw new Error("The file is larger than 20 MB.");
    });
    const { write } = setup(upload);
    chooseFiles("huge.png");
    expect(
      await screen.findByText(
        "huge.png couldn't be uploaded. The file is larger than 20 MB.",
      ),
    ).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });

  it("leaves server details out of a failed upload", async () => {
    const upload = vi.fn(async () => {
      throw new Error(
        "os error 13 writing /var/lib/delight/assets/tmp-91.part",
      );
    });
    const { write } = setup(upload);
    chooseFiles("huge.png");
    expect(
      await screen.findByText("huge.png couldn't be uploaded. Try again."),
    ).toBeTruthy();
    expect(screen.queryByText(/os error|\/var\//)).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps the file name when it looks technical", async () => {
    const upload = vi.fn(async () => {
      throw new Error("The file is larger than 20 MB.");
    });
    setup(upload);
    chooseFiles("tokens.json");
    expect(
      await screen.findByText(
        "tokens.json couldn't be uploaded. The file is larger than 20 MB.",
      ),
    ).toBeTruthy();
  });

  it("renames an asset from the keyboard", async () => {
    const { write } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Rename Hero photo" }));
    const field = screen.getByRole("textbox", {
      name: "New name for Hero photo",
    });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Checkout hero" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0].ops).toEqual([
      { op: "renameAsset", assetId: "ast_heroimage", name: "Checkout hero" },
    ]);
  });

  it("confirms a delete and shows the server's reason", async () => {
    const write = vi.fn(async (_request: LibraryWriteRequest) => {
      throw {
        code: "referenced_by_others",
        message: "Hero photo is used by 2 layers.",
        path: "assetId",
      };
    });
    render(
      <AssetsPanel
        library={fixtureLibrary()}
        write={write}
        upload={vi.fn(async () => logo)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete Hero photo" }));
    const confirm = screen.getByRole("button", { name: "Yes, delete" });
    expect(document.activeElement).toBe(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0].ops).toEqual([
      { op: "deleteAsset", assetId: "ast_heroimage" },
    ]);
    const message = await screen.findByText("Hero photo is used by 2 layers.");
    expect(message.closest("[role=alert]")?.textContent).toBe(
      "Hero photo is used by 2 layers.",
    );
  });

  it("filters by name", async () => {
    setup();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search assets" }), {
      target: { value: "atlas" },
    });
    expect(screen.getByText("No images match.")).toBeTruthy();
    expect(screen.getByText("Atlas Grotesk")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Mystery Sans")).toBeNull());
  });
});
