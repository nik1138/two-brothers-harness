/**
 * In-memory process-local metrics for the `serve` backend. No persistence, no
 * labels, no task/run/model content вЂ” just fixed counters and gauges for
 * local observability.
 *
 * Counters are monotonic; gauges are point-in-time values. The key set is
 * fixed so memory stays bounded and snapshots stay comparable.
 */

export const METRIC_VERSION = 1 as const;

export const COUNTER_KEYS = [
  "runs_submitted",
  "runs_completed",
  "runs_failed",
  "runs_cancelled",
  "tool_calls",
  "tool_errors",
  "approvals_requested",
  "approvals_allowed",
  "approvals_denied",
  "tokens_input",
  "tokens_output",
] as const;

export const GAUGE_KEYS = [
  "runs_active",
  "runs_queued",
  "runs_awaiting_approval",
  "sse_clients",
] as const;

export type CounterName = (typeof COUNTER_KEYS)[number];
export type GaugeName = (typeof GAUGE_KEYS)[number];
export type CountersSnapshot = Record<CounterName, number>;
export type GaugesSnapshot = Record<GaugeName, number>;

export interface MetricsSnapshot {
  version: typeof METRIC_VERSION;
  since: string;
  uptime_seconds: number;
  counters: CountersSnapshot;
  gauges: GaugesSnapshot;
}

export interface MetricsRegistryOptions {
  /** Injectable clock for tests; defaults to Date.now(). */
  now?: () => number;
  /** Package/server version reported in snapshots. */
  version?: string;
}

const COUNTER_SET: ReadonlySet<string> = new Set(COUNTER_KEYS);
const GAUGE_SET: ReadonlySet<string> = new Set(GAUGE_KEYS);

function emptyCounters(): CountersSnapshot {
  const out = {} as CountersSnapshot;
  for (const key of COUNTER_KEYS) out[key] = 0;
  return out;
}

function emptyGauges(): GaugesSnapshot {
  const out = {} as GaugesSnapshot;
  for (const key of GAUGE_KEYS) out[key] = 0;
  return out;
}

export class MetricsRegistry {
  private readonly counters: CountersSnapshot = emptyCounters();
  private readonly gauges: GaugesSnapshot = emptyGauges();
  private readonly startedAtMs: number;
  private readonly now: () => number;
  readonly packageVersion: string;

  constructor(options: MetricsRegistryOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.startedAtMs = this.now();
    this.packageVersion = options.version ?? "";
  }

  /** Monotonic counter increment. Unknown keys and negative/non-finite deltas are ignored. */
  increment(name: CounterName, delta = 1): void {
    if (!COUNTER_SET.has(name)) return;
    if (!Number.isFinite(delta) || delta < 0) return;
    this.counters[name] += delta;
  }

  /** Set a point-in-time gauge. Unknown keys and non-finite values are ignored. */
  set(name: GaugeName, value: number): void {
    if (!GAUGE_SET.has(name)) return;
    if (!Number.isFinite(value)) return;
    this.gauges[name] = value;
  }

  /** Read a gauge value (0 for unknown keys). */
  gauge(name: GaugeName): number {
    return GAUGE_SET.has(name) ? this.gauges[name] : 0;
  }

  snapshot(): MetricsSnapshot {
    const now = this.now();
    const uptimeSeconds = Math.max(0, Math.floor((now - this.startedAtMs) / 1000));
    return {
      version: METRIC_VERSION,
      since: new Date(this.startedAtMs).toISOString(),
      uptime_seconds: uptimeSeconds,
      counters: { ...this.counters },
      gauges: { ...this.gauges },
    };
  }
}
