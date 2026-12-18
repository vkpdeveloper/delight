// @delight/sync-client: the editor's live connection to the Delight runtime.
//
// Create one SyncClient per tab, watch what the editor shows, and read the
// state with React's useSyncExternalStore:
//
//   const client = new SyncClient({ url, projectId });
//   client.connect();
//   const release = client.watch({ kind: "artboard", artboardId });
//   const state = useSyncExternalStore(client.subscribe, client.getSnapshot);

export { type BackoffOptions, backoffDelay, DEFAULT_BACKOFF } from "./backoff";
export { SyncClient, subscriptionKey } from "./client";
export type { NodeEdit } from "./mutation";
export {
  type SyncSocket,
  type SyncSocketCloseInfo,
  type SyncSocketFactory,
  type SyncSocketHandlers,
  webSocketFactory,
} from "./socket";
export {
  type ConnectionStatus,
  changedFields,
  type Draft,
  type FieldConflict,
  type FieldValue,
  fieldKey,
  initialState,
  type LibraryState,
  NODE_FIELDS,
  type NodeField,
  type PendingWrite,
  type RemoteValue,
  readField,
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
