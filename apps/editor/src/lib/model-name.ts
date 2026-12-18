// A model's name as a person would say it. Agents declare the exact model
// ID their host uses, such as `claude-opus-5-5[1m]`, `gpt-6.3-astra` or
// `us.anthropic.claude-sonnet-4-5-20250929-v1:0`; the editor shows
// "Claude Opus 5.5", "GPT-6.3 Astra" and "Claude Sonnet 4.5".

/**
 * Reasoning effort levels. Some hosts fold the effort into the model ID,
 * such as `gpt-5-high`; the editor never shows the effort, so a trailing
 * level is dropped. `max` stays: in `gpt-5.1-codex-max` it is the model.
 */
const EFFORT = /^(?:minimal|low|medium|high|xhigh)$/i;
/** An effort written after a readable name: "(high)", "· high effort". */
const EFFORT_SUFFIX =
  /\s*(?:\((?:minimal|low|medium|high|xhigh|max)(?:\s+(?:effort|reasoning))?\)|[·,]\s*(?:minimal|low|medium|high|xhigh|max)(?:\s+(?:effort|reasoning))?|\s(?:minimal|low|medium|high|xhigh|max)\s+(?:effort|reasoning))$/i;

/** Words with their own casing. */
const WORDS: Record<string, string> = {
  deepseek: "DeepSeek",
  minimax: "MiniMax",
  openai: "OpenAI",
  gpt: "GPT",
  glm: "GLM",
  oss: "OSS",
  qwq: "QwQ",
  chatgpt: "ChatGPT",
  xai: "xAI",
  mini: "mini",
  nano: "nano",
};

/** Hosts and providers that come before the model's own name. */
const PROVIDER_PREFIX =
  /^(?:(?:us|eu|apac|global|jp|au)\.)?(?:anthropic|openai|google|meta|amazon|mistral|cohere|deepseek|qwen|xai|moonshotai|ai21)\./i;

function isNumber(token: string): boolean {
  return /^\d+(?:\.\d+)*$/.test(token);
}

/** A build date or snapshot: `20250929`, `2024`, `0613`. */
function isSnapshot(token: string): boolean {
  return /^\d{4,}$/.test(token);
}

function word(token: string, family: string): string {
  const lower = token.toLowerCase();
  // Own entries only, so a model called `constructor` isn't looked up on
  // Object.prototype.
  const known = Object.hasOwn(WORDS, lower) ? WORDS[lower] : undefined;
  if (known !== undefined) {
    // GPT writes "mini" and "nano" in lower case; other families don't.
    if ((lower === "mini" || lower === "nano") && family !== "gpt") {
      return `${token[0].toUpperCase()}${token.slice(1).toLowerCase()}`;
    }
    return known;
  }
  if (isNumber(token)) return token;
  // Sizes and short codes: 70b → 70B, a35b → A35B, k2 → K2, v3.1 → V3.1.
  if (
    /^\d+(?:\.\d+)?[bkmt]$/i.test(token) ||
    /^[a-z]\d+(?:\.\d+)?[a-z]?$/i.test(token)
  ) {
    return token.toUpperCase();
  }
  return `${token[0].toUpperCase()}${token.slice(1)}`;
}

/**
 * The model's name as people write it, or null when the agent didn't say.
 * A name that already reads like one, with spaces, is kept as it is.
 */
export function readableModelName(id: string | undefined): string | null {
  const trimmed = (id ?? "").trim();
  if (trimmed === "" || trimmed.toLowerCase() === "unknown") return null;
  // Drop an effort written after the name first, so `claude-opus-5-5 (high)`
  // reads the same as `claude-opus-5-5`.
  const raw = /\s/.test(trimmed)
    ? trimmed.replace(EFFORT_SUFFIX, "").trim()
    : trimmed;
  if (raw === "") return null;
  if (/\s/.test(raw)) return raw;

  let text = raw
    // OpenRouter and friends: `anthropic/claude-sonnet-4.5`.
    .replace(/^.*\//, "")
    // Bedrock: `us.anthropic.claude-…-v1:0`.
    .replace(PROVIDER_PREFIX, "")
    .replace(/-v\d+:\d+$/i, "")
    // Vertex: `claude-opus-4-1@20250805`.
    .replace(/@.*$/, "")
    // Context-window tags: `[1m]`.
    .replace(/\[[^\]]*\]$/, "")
    .replace(/:latest$/i, "")
    .replace(/[-_](?:latest|preview-\d{2}-\d{2})$/i, (match) =>
      match.toLowerCase().includes("preview") ? "-preview" : "",
    )
    // Dates: `-2024-08-06`, `-20250929`, also before an effort, as in
    // `gpt-5-2025-08-07-high`.
    .replace(
      /[-_]\d{4}-\d{2}-\d{2}(?=$|[-_](?:minimal|low|medium|high|xhigh)$)/i,
      "",
    );

  const tokens = text.split(/[-_:\s]+/).filter((token) => token !== "");
  if (tokens.length === 0) return raw;

  // OpenAI's reasoning models keep their own names: `o3`, `o4-mini`.
  if (/^o\d+$/i.test(tokens[0])) {
    const kept = tokens.filter((token) => !isSnapshot(token));
    while (kept.length > 1 && EFFORT.test(kept[kept.length - 1])) kept.pop();
    return kept.join("-").toLowerCase();
  }

  const family = tokens[0].toLowerCase();
  const kept = tokens.filter((token) => !isSnapshot(token));
  // `mistral-medium` is a model; `gpt-5-high` is GPT-5 at high effort.
  while (kept.length > 2 && EFFORT.test(kept[kept.length - 1])) kept.pop();
  // Neighbouring version numbers join with a dot: claude 3 5 → 3.5.
  const merged: string[] = [];
  for (const token of kept) {
    const last = merged[merged.length - 1];
    if (
      last !== undefined &&
      /^\d{1,2}$/.test(token) &&
      /^\d{1,2}(?:\.\d{1,2})*$/.test(last) &&
      merged.length > 1
    ) {
      merged[merged.length - 1] = `${last}.${token}`;
    } else {
      merged.push(token);
    }
  }

  // GPT, GLM and ChatGPT put the version right after a hyphen: GPT-5.1.
  if (
    (family === "gpt" || family === "glm" || family === "chatgpt") &&
    merged.length > 1
  ) {
    const [head, version, ...rest] = merged;
    return [
      `${word(head, family)}-${word(version, family)}`,
      ...rest.map((t) => word(t, family)),
    ].join(" ");
  }
  text = merged.map((token) => word(token, family)).join(" ");
  return text;
}
