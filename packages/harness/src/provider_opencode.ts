/**
 * OpenCode-specific provider helpers: endpoint detection, client identity
 * headers, and the session-file stem used as a stable per-conversation id.
 *
 * Extracted from `provider.ts` (BE-R2) without behavior change. `provider.ts`
 * re-exports everything from this module, so the public API is unchanged.
 */

/** OpenCode's host: requests there require a stable per-conversation id. */
const OPENCODE_HOST = "opencode.ai";

/** Client identity for OpenCode routing/attribution (never a generic SDK name). */
export const TWO_BROTHERS_CLIENT_NAME = "two-brothers";
export const TWO_BROTHERS_USER_AGENT = "two-brothers-harness";

/** True for the OpenCode Zen/Go endpoint (including custom paths on its host). */
export function isOpenCodeEndpoint(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === OPENCODE_HOST;
  } catch {
    return false;
  }
}

/**
 * Identity headers OpenCode requires on every request: a self-identifying
 * user agent, the client name (Pi/OpenCode convention) and, when known, the
 * stable per-conversation `x-opencode-session` used for routing and prompt
 * caching. Other endpoints return `{}` so their request bytes stay unchanged.
 */
export function openCodeClientHeaders(
  baseUrl: string,
  sessionId?: string,
): Record<string, string> {
  if (!isOpenCodeEndpoint(baseUrl)) return {};
  const headers: Record<string, string> = {
    "User-Agent": TWO_BROTHERS_USER_AGENT,
    "x-opencode-client": TWO_BROTHERS_CLIENT_NAME,
  };
  const id = sessionId?.trim();
  if (id) headers["x-opencode-session"] = id;
  return headers;
}

/** The session-file stem, stable across resume (the `.jsonl` extension drops). */
export function providerSessionIdFromFile(sessionFile: string | undefined): string | undefined {
  const file = sessionFile?.trim();
  if (!file) return undefined;
  const base = file.split(/[\\/]/).pop() ?? "";
  const stem = base.replace(/\.jsonl$/i, "").trim();
  return stem === "" ? undefined : stem;
}