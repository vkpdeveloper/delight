// The transport under the sync client: one text-frame connection per tab.
//
// The client never touches a WebSocket directly. It asks a factory for a
// socket and gets callbacks, so tests can swap in an in-process server and
// the editor can use the browser's WebSocket.

/** Callbacks a socket reports to. */
export interface SyncSocketHandlers {
  onOpen(): void;
  onMessage(data: string): void;
  onClose(info: SyncSocketCloseInfo): void;
}

/** Why a socket closed, when the transport says. */
export interface SyncSocketCloseInfo {
  code?: number;
  reason?: string;
}

/** A connection that sends text frames. */
export interface SyncSocket {
  send(data: string): void;
  close(): void;
}

/** Opens a connection to `url` and reports to `handlers`. */
export type SyncSocketFactory = (
  url: string,
  handlers: SyncSocketHandlers,
) => SyncSocket;

/** The parts of a browser WebSocket the default factory uses. */
interface WebSocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

type WebSocketConstructor = new (url: string) => WebSocketLike;

/**
 * Uses the global WebSocket (browsers, Bun, Node 22 and later). An error is
 * always followed by a close, so only the close is reported.
 */
export const webSocketFactory: SyncSocketFactory = (url, handlers) => {
  const Constructor = (
    globalThis as unknown as { WebSocket?: WebSocketConstructor }
  ).WebSocket;
  if (Constructor === undefined) {
    throw new Error("No WebSocket is available in this environment.");
  }
  const socket = new Constructor(url);
  socket.onopen = () => handlers.onOpen();
  socket.onmessage = (event) => {
    if (typeof event.data === "string") {
      handlers.onMessage(event.data);
    }
  };
  socket.onclose = (event) =>
    handlers.onClose({ code: event.code, reason: event.reason });
  socket.onerror = () => {
    // A close always follows an error, and the close is what is reported.
  };
  return {
    send: (data) => socket.send(data),
    close: () => socket.close(),
  };
};
