import { expect, test } from "vitest";
import { cn } from "@/lib/utils";

test("cn skips false values and resolves conflicting utilities", () => {
  expect(cn("p-2", false && "hidden", "p-4")).toBe("p-4");
});
