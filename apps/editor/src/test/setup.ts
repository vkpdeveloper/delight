import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { installMatchMedia, setReducedMotion, setViewport } from "@/test/media";

installMatchMedia();

// jsdom leaves these out; the shell and Base UI only need them to exist.
if (typeof window.ResizeObserver === "undefined") {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
// The scroll area waits for running animations before measuring its bar.
Element.prototype.getAnimations ??= () => [];
window.requestAnimationFrame ??= (run) =>
  window.setTimeout(() => run(performance.now()), 16);
window.cancelAnimationFrame ??= (id) => window.clearTimeout(id);

beforeEach(() => {
  setReducedMotion(false);
  setViewport(1440, 900);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-agent-motion");
});
