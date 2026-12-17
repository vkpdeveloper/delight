// Reconnect delays: exponential growth with jitter, capped.

/** How reconnect delays grow. */
export interface BackoffOptions {
  /** Delay before the first retry, in milliseconds. */
  initialMs: number;
  /** Largest delay, in milliseconds. */
  maxMs: number;
  /** Growth per failed attempt. */
  factor: number;
  /** Share of each delay that is random, from 0 (none) to 1 (all). */
  jitter: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = {
  initialMs: 250,
  maxMs: 10_000,
  factor: 2,
  jitter: 0.5,
};

/**
 * The delay before retry number `attempt` (0 for the first retry). `random`
 * returns a number in [0, 1); the jitter removes up to `jitter` of the delay
 * so many tabs reconnecting at once spread out.
 */
export function backoffDelay(
  attempt: number,
  options: BackoffOptions,
  random: () => number,
): number {
  const exponent = Math.max(0, attempt);
  const base = Math.min(
    options.maxMs,
    options.initialMs * options.factor ** exponent,
  );
  const jitter = Math.min(1, Math.max(0, options.jitter));
  return Math.round(base * (1 - jitter * random()));
}
