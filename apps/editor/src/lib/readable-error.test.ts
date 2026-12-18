import { describe, expect, it } from "vitest";
import {
  CANT_REACH,
  isTechnical,
  readableError,
  SOMETHING_WENT_WRONG,
} from "./readable-error";

describe("readableError", () => {
  it("keeps a sentence written for people", () => {
    expect(
      readableError({
        code: "permission_denied",
        message: "Your sign-in can't pair or revoke agents.",
        nextAction: "Ask the person who runs Delight to pair the agent.",
      }),
    ).toBe("Your sign-in can't pair or revoke agents.");
  });

  it("reads the server error inside a wrapper", () => {
    const wrapped = Object.assign(
      new Error("A project name is 1 to 120 characters."),
      {
        error: {
          code: "invalid_request",
          message: "A project name is 1 to 120 characters.",
        },
      },
    );
    expect(readableError(wrapped)).toBe(
      "A project name is 1 to 120 characters.",
    );
  });

  it("quotes names the way the app does and starts with a capital", () => {
    expect(readableError("`Billing.delight` isn't in your recent files.")).toBe(
      "“Billing.delight” isn't in your recent files.",
    );
    expect(readableError("the projects folder was not found.")).toBe(
      "The projects folder was not found.",
    );
    expect(readableError("huge.png couldn't be uploaded.")).toBe(
      "huge.png couldn't be uploaded.",
    );
  });

  it.each([
    "`p_8f2c91` is not a page ID.",
    "Couldn't use the projects folder: Permission denied (os error 13)",
    "The request stopped unexpectedly: task 12 panicked.",
    "This runtime speaks sync protocol 3, not 2.",
    "The server answered 500.",
    "Delight couldn't read /Users/kuru/Delight/atom.delight",
    "At ops[2].set.fill the value is wrong.",
  ])("hides details only a developer could act on: %s", (message) => {
    expect(isTechnical(message)).toBe(true);
    expect(readableError({ code: "internal", message })).toBe(
      SOMETHING_WENT_WRONG,
    );
    expect(readableError(new Error(message), "Try again.")).toBe("Try again.");
  });

  it("says Delight can't be reached when the browser couldn't fetch", () => {
    expect(readableError(new TypeError("Failed to fetch"))).toBe(CANT_REACH);
  });

  it("falls back when there is nothing to say", () => {
    expect(readableError(undefined)).toBe(SOMETHING_WENT_WRONG);
    expect(readableError({ message: "  " }, "Try again.")).toBe("Try again.");
  });
});
