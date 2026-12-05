/**
 * Normalized usage fields shared by the TUI app and model reducers.
 *
 * Both reducers previously inlined the same tolerant coercion of a provider's
 * usage object into `input`/`prompt`/`output`/`cached`/`percent`. Keeping the
 * normalization here (pure, no UI formatting) means a change to the coercion
 * lands in one place; the status text each reducer builds stays local.
 */
export interface NormalizedUsage {
  input: number;
  prompt: number;
  output: number;
  cached: number;
  percent: number;
}

function unwrapUsage(value: unknown): unknown {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (
      "usage" in record &&
      record.usage !== null &&
      typeof record.usage === "object" &&
      !Array.isArray(record.usage)
    ) {
      return record.usage;
    }
  }
  return value;
}

export function usageFields(value: unknown): NormalizedUsage {
  const usage = (unwrapUsage(value) ?? {}) as Record<string, unknown>;
  const input = Number(usage.input_tokens ?? 0) || 0;
  const prompt = Number(usage.prompt_tokens ?? input) || input;
  const output = Number(usage.output_tokens ?? 0) || 0;
  const cached = Number(usage.cached_tokens ?? 0) || 0;
  const percent =
    prompt > 0
      ? Math.min(100, Math.round((cached * 100) / prompt))
      : cached > 0
        ? 100
        : 0;
  return { input, prompt, output, cached, percent };
}

/** Alias used by callers that think of this as normalization. */
export const normalizeUsage = usageFields;
export const normalizedUsage = usageFields;
