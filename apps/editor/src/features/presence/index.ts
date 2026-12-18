// Presence: live cursors for people and agents, agent activity tags, the
// presence row, follow agent, and the shared ActorBadge used wherever an
// actor is shown.

export {
  ActorAvatar,
  type ActorAvatarProps,
  ActorBadge,
  type ActorBadgeProps,
  type ActorBadgeSize,
} from "./actor-badge";
export {
  ActorDetails,
  type ActorDetailsProps,
  useDetailsDisclosure,
} from "./actor-details";
export {
  activityWord,
  actorAccessibleName,
  actorBrand,
  actorClientKind,
  actorDetailRows,
  actorInitials,
  actorModelName,
  actorToolLabel,
  formatActivityLine,
  formatWriteLine,
  readableTextColor,
} from "./actor-text";
export {
  ArtboardActivityLayer,
  type ArtboardActivityLayerProps,
  ArtboardActivityTag,
  type ArtboardActivityTagProps,
} from "./artboard-activity";
export { CursorLayer, type CursorLayerProps } from "./cursor-layer";
export {
  type CursorGoal,
  CursorSpring,
  useCursorSpring,
} from "./cursor-spring";
export { resolveCursorTarget, toScreen } from "./cursor-target";
export {
  createFollowController,
  createFollowLocator,
  type FollowController,
  type ManualViewportInput,
  useFollowing,
} from "./follow";
export { FollowPill, type FollowPillProps } from "./follow-pill";
export { stackLabels } from "./labels";
export { ClientMark, type ClientMarkProps } from "./marks";
export { durations, easings, springs, useReducedMotion } from "./motion";
export { PresenceList, type PresenceListProps } from "./presence-list";
export { browserScheduler } from "./scheduler";
export {
  type AgentWriteSequencer,
  sequenceAgentWrite,
  WRITE_APPLY_DEADLINE_MS,
  WRITE_ARRIVAL_DELAY_MS,
  WRITE_REVEAL_DEADLINE_MS,
} from "./sequence";
export {
  createPresenceStore,
  type PresenceStoreController,
  type PresenceStoreOptions,
  sameCursorTarget,
} from "./store";
export type {
  ArrivalGate,
  Box,
  CanvasTransform,
  FrameScheduler,
  Point,
  PresenceEntry,
  PresenceStore,
  ResolveArtboardBox,
  ResolveNodeBox,
} from "./types";
export { usePresenceEntries } from "./use-presence";
