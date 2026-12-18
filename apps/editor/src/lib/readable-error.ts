// Turns an error from Delight into a sentence a person can read. Server
// errors are written for agents as well as people: they can carry ids, file
// paths, operating-system details and a next step naming an MCP tool. People
// see the plain sentence, or a calm fallback when the sentence is technical.

/** What most failures say when the details are only for developers. */
export const SOMETHING_WENT_WRONG = "Something went wrong. Try again.";

/** What a failed request says when Delight can't be reached at all. */
export const CANT_REACH =
  "Can't reach Delight. Check that it's running and try again.";

/**
 * Details people can't act on: internal ids such as `p_8f2c`, file paths,
 * operating-system and database errors, HTTP statuses, protocol versions and
 * the browser's own network errors.
 */
const TECHNICAL = [
  /`[a-z]{1,4}_[A-Za-z0-9-]{3,}`/,
  /\b(?:page|node|layer|artboard|project|component|variable|mode|asset|checkpoint|actor|agent|op|operation) ID\b/i,
  /\bos error\b/i,
  /\b(?:sqlite|rusqlite|serde|tokio|join ?error|panicked|stack trace)\b/i,
  /\b(?:protocol|schema) (?:version )?\d+/i,
  /\b(?:answered|status) \d{3}\b/i,
  /\b(?:failed to fetch|networkerror|load failed|unexpected token|json)\b/i,
  /(?:^|[\s(“"'`])(?:~|\.{1,2})?\/[^\s/]+\/[^\s]+/,
  /\b[A-Za-z]:\\/,
  /\bops?\[\d+\]/,
  /\b(?:answered oddly|stopped unexpectedly|returned no)\b/i,
];

/** Whether a message holds details only a developer could act on. */
export function isTechnical(message: string): boolean {
  return TECHNICAL.some((pattern) => pattern.test(message));
}

/**
 * `name` becomes “name”, the way the rest of the app quotes names, and a
 * sentence that opens on a plain word starts with a capital letter. A file
 * name such as huge.png keeps its own spelling.
 */
function tidy(message: string): string {
  const quoted = message.replace(/`([^`]+)`/g, "“$1”");
  return /^[a-z]+[\s,]/.test(quoted)
    ? quoted.charAt(0).toUpperCase() + quoted.slice(1)
    : quoted;
}

/** The message an error carries, wherever it keeps it. */
function messageOf(error: unknown): string | undefined {
  if (typeof error === "string") return error;
  if (error === null || typeof error !== "object") return undefined;
  // A wrapper such as StartError or HistoryError keeps the server's error.
  const inner = (error as { error?: unknown }).error;
  if (inner !== null && typeof inner === "object" && "message" in inner) {
    const message = (inner as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : undefined;
}

/**
 * One sentence about what went wrong, never an id, path or code. The next
 * step a server error suggests is written for agents, so it is left out.
 */
export function readableError(
  error: unknown,
  fallback: string = SOMETHING_WENT_WRONG,
): string {
  // The browser's own fetch failure: the server isn't there.
  if (
    error instanceof TypeError &&
    /fetch|network|load failed/i.test(error.message)
  ) {
    return CANT_REACH;
  }
  const message = messageOf(error)?.trim();
  if (message === undefined || message === "" || isTechnical(message)) {
    return fallback;
  }
  return tidy(message);
}
