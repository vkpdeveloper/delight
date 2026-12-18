// How this person likes the projects home laid out, kept in this browser.

import type { HomeSort } from "./model";

export type HomeLayout = "grid" | "list";

const LAYOUT_KEY = "delight.home-layout";
const SORT_KEY = "delight.home-sort";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable; the choice then lasts for this visit.
  }
}

export function initialLayout(): HomeLayout {
  return read(LAYOUT_KEY) === "list" ? "list" : "grid";
}

export function saveLayout(layout: HomeLayout): void {
  write(LAYOUT_KEY, layout);
}

export function initialSort(): HomeSort {
  const stored = read(SORT_KEY);
  return stored === "edited" || stored === "name" ? stored : "opened";
}

export function saveSort(sort: HomeSort): void {
  write(SORT_KEY, sort);
}
