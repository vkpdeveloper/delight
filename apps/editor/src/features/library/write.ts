import {
  type ProtocolError,
  ProtocolErrorSchema,
  type WriteResult,
} from "@delight/protocol";
import { useCallback, useRef, useState } from "react";
import type { LibraryWrite, LibraryWriteRequest } from "./types";

/** Reads a rejected write as a `ProtocolError`, whatever was thrown. */
export function toProtocolError(error: unknown): ProtocolError {
  const parsed = ProtocolErrorSchema.safeParse(error);
  if (parsed.success) {
    return parsed.data;
  }
  if (error instanceof Error) {
    return { code: "internal", message: error.message };
  }
  return { code: "internal", message: "The change couldn't be saved." };
}

export interface WriteRunner {
  /** Sends one write; resolves undefined when it failed or one is in flight. */
  run: (request: LibraryWriteRequest) => Promise<WriteResult | undefined>;
  pending: boolean;
  error: ProtocolError | undefined;
  clearError: () => void;
}

/**
 * Wraps the write callback so a control can't send the same change twice
 * while one is in flight, and keeps the last error to show with its path.
 */
export function useWrite(write: LibraryWrite): WriteRunner {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ProtocolError | undefined>(undefined);
  const inFlight = useRef(false);
  const run = useCallback(
    async (request: LibraryWriteRequest) => {
      if (inFlight.current) {
        return undefined;
      }
      inFlight.current = true;
      setPending(true);
      setError(undefined);
      try {
        return await write(request);
      } catch (caught) {
        setError(toProtocolError(caught));
        return undefined;
      } finally {
        inFlight.current = false;
        setPending(false);
      }
    },
    [write],
  );
  const clearError = useCallback(() => setError(undefined), []);
  return { run, pending, error, clearError };
}
