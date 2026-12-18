import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ArtboardActivityLayer } from "./artboard-activity";
import {
  ARTBOARD_ID,
  amberFalcon,
  cobaltHeron,
  mayaChen,
  nodeCursor,
  presenceOf,
} from "./fixtures";
import { FollowPill } from "./follow-pill";
import { PresenceList } from "./presence-list";
import { createPresenceStore } from "./store";
import { createManualScheduler } from "./testing";

afterEach(() => {
  cleanup();
});

function storeWithEveryone() {
  const store = createPresenceStore({ scheduler: createManualScheduler() });
  store.upsert(
    presenceOf(amberFalcon, {
      cursor: nodeCursor("n_header000001"),
      activity: "writing",
      label: "Setting the title",
    }),
  );
  store.upsert(presenceOf(cobaltHeron, { activity: "reading" }));
  store.upsert(presenceOf(mayaChen));
  return store;
}

describe("PresenceList", () => {
  test("shows everyone here with details on focus, and follows an agent", () => {
    const store = storeWithEveryone();
    const onToggleFollow = vi.fn();
    render(
      <PresenceList
        followingId={cobaltHeron.id}
        onToggleFollow={onToggleFollow}
        selfActorId={mayaChen.id}
        store={store}
      />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(2);

    const followAmber = screen.getByRole("button", {
      name: "Follow Amber Falcon, Codex",
    });
    expect(followAmber.getAttribute("aria-pressed")).toBe("false");
    expect(followAmber.querySelector('[data-working="true"]')).not.toBeNull();
    fireEvent.click(followAmber);
    expect(onToggleFollow).toHaveBeenCalledWith(amberFalcon.id);

    const stopCobalt = screen.getByRole("button", {
      name: "Stop following Cobalt Heron, Claude Code",
    });
    expect(stopCobalt.getAttribute("aria-pressed")).toBe("true");
    act(() => {
      stopCobalt.focus();
    });
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toContain("Claude Code");
    expect(tip.textContent).toContain("Claude Code");
    expect(tip.textContent).toContain("Claude Sonnet 4.5");
    expect(tip.textContent).not.toContain("medium");
  });

  test("a person is listed without a follow action", () => {
    const store = storeWithEveryone();
    render(<PresenceList onToggleFollow={vi.fn()} store={store} />);
    const maya = document.querySelector<HTMLButtonElement>(
      `button[data-actor-id="${mayaChen.id}"]`,
    );
    expect(maya).not.toBeNull();
    expect(maya?.getAttribute("aria-label")).toBeNull();
    expect(maya?.textContent).toContain("Maya Chen");
  });

  test("leaves out actors who have left", () => {
    const store = storeWithEveryone();
    render(<PresenceList store={store} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    act(() => {
      store.remove(cobaltHeron.id);
    });
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("ArtboardActivityLayer", () => {
  test("tags the artboard with each working agent's name, client and activity", () => {
    const store = storeWithEveryone();
    const onActivateActor = vi.fn();
    render(
      <ArtboardActivityLayer
        onActivateActor={onActivateActor}
        resolveArtboardBox={(artboardId) =>
          artboardId === ARTBOARD_ID
            ? { x: 0, y: 0, width: 1280, height: 900 }
            : undefined
        }
        store={store}
        transform={{ x: 0, y: 0, scale: 1 }}
      />,
    );
    const amber = screen.getByRole("button", {
      name: "Amber Falcon, Codex · writing",
    });
    expect(amber.querySelector('[data-client-kind="codex"]')).not.toBeNull();
    const cobalt = screen.getByRole("button", {
      name: "Cobalt Heron, Claude Code · reading",
    });
    expect(
      cobalt.querySelector('[data-client-kind="claudeCode"]'),
    ).not.toBeNull();
    // People get no tag.
    expect(screen.getAllByRole("button")).toHaveLength(2);
    fireEvent.click(amber);
    expect(onActivateActor).toHaveBeenCalledWith(amberFalcon.id);
  });

  test("an idle agent has no tag", () => {
    const store = createPresenceStore({ scheduler: createManualScheduler() });
    store.upsert(presenceOf(amberFalcon, { activity: "idle" }));
    render(
      <ArtboardActivityLayer
        resolveArtboardBox={() => ({ x: 0, y: 0, width: 100, height: 100 })}
        store={store}
        transform={{ x: 0, y: 0, scale: 1 }}
      />,
    );
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

describe("FollowPill", () => {
  test("names the followed agent and stops on Stop or Escape", () => {
    const onStop = vi.fn();
    render(<FollowPill actor={amberFalcon} onStop={onStop} />);
    expect(document.body.textContent).toContain("Following");
    expect(document.body.textContent).toContain("Amber Falcon");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  test("shows nothing and ignores Escape when not following", () => {
    const onStop = vi.fn();
    render(<FollowPill actor={undefined} onStop={onStop} />);
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).not.toHaveBeenCalled();
  });
});
