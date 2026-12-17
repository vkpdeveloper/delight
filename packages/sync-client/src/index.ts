// @delight/sync-client: the editor's live connection to the Delight runtime.
//
// Create one SyncClient per tab, watch what the editor shows, and read the
// state with React's useSyncExternalStore:
//
//   const client = new SyncClient({ url, projectId });
//   client.connect();
//   const release = client.watch({ kind: "artboard", artboardId });
//   const state = useSyncExternalStore(client.subscribe, client.getSnapshot);

export { backoffDelay, type BackoffOptions, DEFAULT_BACKOFF } from "./backoff";
export { subscriptionKey, SyncClient } from "./client";
export type { NodeEdit } from "./mutation";
export {
  type SyncSocket,
  type SyncSocketCloseInfo,
  type SyncSocketFactory,
  type SyncSocketHandlers,
  webSocketFactory,
} from "./socket";
export {
  changedFields,
  type ConnectionStatus,
  type Draft,
  type FieldConflict,
  fieldKey,
  type FieldValue,
  initialState,
  type LibraryState,
  NODE_FIELDS,
  type NodeField,
  type PendingWrite,
  readField,
  type RemoteValue,
  type SubscriptionState,
  type SubscriptionStatus,
  type SyncState,
  valuesEqual,
  type WriteStatus,
} from "./state";
export type {
  OpInput,
  PresenceUpdateInput,
  ResyncCause,
  SubscriptionSpec,
  SyncClientOptions,
  SyncEvent,
  UnsavedInput,
  WriteHandle,
  WriteInput,
  WriteOutcome,
} from "./types";
