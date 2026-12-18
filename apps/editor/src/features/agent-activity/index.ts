// Agents at work (W2-11): agents' cursors, tags and following, tied to the
// canvas and its motion for the layers agents add, move and remove.

export { AgentsAtWork, type AgentsAtWorkProps } from "./agents-at-work";
export { followAgent, followTarget, useFollowAgent } from "./follow";
export type {
  AgentCanvas,
  CanvasCamera,
  CanvasNavigation,
  CanvasRect,
} from "./types";
