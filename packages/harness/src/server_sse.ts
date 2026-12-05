import type { TokenStreamEvent } from "./runstream.ts";

/**
 * One NAMED SSE frame for a live thinking/text token
 * (`GET /api/runs/{run_id}/events`). Deliberately has no `id:` line: named
 * token frames are ephemeral side-channel data, so the EventSource
 * last-event-id / `?after` replay cursor keeps counting only the persisted
 * typed runtime events. `kind` is always present (`"text"` for anything the
 * producer did not explicitly tag as reasoning).
 */
export function tokenSseFrame(runId: string, event: TokenStreamEvent): string {
  // Every typed runtime event on this stream carries epoch seconds, so the
  // named token frame does too (the harness token event's `at` is ISO-8601;
  // convert, falling back to the write time if it were ever malformed).
  const parsedAt = Date.parse(event.at);
  const at = Number.isFinite(parsedAt)
    ? Math.floor(parsedAt / 1000)
    : Math.floor(Date.now() / 1000);
  const payload = {
    type: "token",
    run_id: runId,
    role: event.role,
    kind: event.kind === "thinking" ? "thinking" : "text",
    delta: event.delta,
    at,
  };
  return `event: token\ndata: ${JSON.stringify(payload)}\n\n`;
}
