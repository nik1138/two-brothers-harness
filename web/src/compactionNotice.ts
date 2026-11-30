/** Bound a compaction warning to a single operator-facing notice. */
export const COMPACTION_WARNING_NOTICE_MAX = 320

export function formatCompactionWarning(warning: unknown): string {
  const text = typeof warning === 'string' && warning.trim()
    ? warning.trim()
    : 'Context compaction degraded; the session was not compacted.'
  return text.length > COMPACTION_WARNING_NOTICE_MAX
    ? `${text.slice(0, COMPACTION_WARNING_NOTICE_MAX - 1)}…`
    : text
}
