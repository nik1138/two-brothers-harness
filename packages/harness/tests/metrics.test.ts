/**
 * MetricsRegistry unit tests: monotonic counters, fixed keys, snapshot,
 * injectable clock, bounded memory. No server, no I/O.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COUNTER_KEYS,
  GAUGE_KEYS,
  METRIC_VERSION,
  MetricsRegistry,
} from "../src/metrics.ts";

test("snapshot has fixed key set and zero defaults", () => {
  const metrics = new MetricsRegistry({ now: () => 1_700_000_000_000, version: "0.0.0-test" });
  const snap = metrics.snapshot();
  assert.equal(snap.version, METRIC_VERSION);
  assert.equal(snap.since, new Date(1_700_000_000_000).toISOString());
  assert.equal(snap.uptime_seconds, 0);
  assert.deepEqual(Object.keys(snap.counters).sort(), [...COUNTER_KEYS].sort());
  assert.deepEqual(Object.keys(snap.gauges).sort(), [...GAUGE_KEYS].sort());
  for (const key of COUNTER_KEYS) assert.equal(snap.counters[key], 0);
  for (const key of GAUGE_KEYS) assert.equal(snap.gauges[key], 0);
});

test("counters are monotonic and ignore invalid deltas", () => {
  const metrics = new MetricsRegistry({ now: () => 0 });
  metrics.increment("runs_submitted");
  metrics.increment("runs_submitted", 2);
  metrics.increment("runs_submitted", 0);
  metrics.increment("runs_submitted", -1);
  metrics.increment("runs_submitted", Number.NaN);
  metrics.increment("runs_submitted", Number.POSITIVE_INFINITY);
  const snap = metrics.snapshot();
  assert.equal(snap.counters.runs_submitted, 3);
  for (const key of COUNTER_KEYS) {
    if (key !== "runs_submitted") assert.equal(snap.counters[key], 0);
  }
});

test("gauges set point-in-time values and ignore invalid values", () => {
  const metrics = new MetricsRegistry({ now: () => 0 });
  metrics.set("runs_active", 4);
  metrics.set("runs_queued", 2);
  metrics.set("runs_awaiting_approval", 1);
  metrics.set("sse_clients", 3);
  metrics.set("sse_clients", Number.NaN);
  metrics.set("sse_clients", Number.POSITIVE_INFINITY);
  const snap = metrics.snapshot();
  assert.equal(snap.gauges.runs_active, 4);
  assert.equal(snap.gauges.runs_queued, 2);
  assert.equal(snap.gauges.runs_awaiting_approval, 1);
  assert.equal(snap.gauges.sse_clients, 3);
  metrics.set("sse_clients", 0);
  assert.equal(metrics.snapshot().gauges.sse_clients, 0);
});

test("snapshot uses injectable clock for uptime", () => {
  let now = 1_000;
  const metrics = new MetricsRegistry({ now: () => now });
  assert.equal(metrics.snapshot().uptime_seconds, 0);
  now = 12_345;
  assert.equal(metrics.snapshot().uptime_seconds, 11);
  now = 999;
  assert.equal(metrics.snapshot().uptime_seconds, 0);
});

test("keys never grow beyond fixed key set", () => {
  const metrics = new MetricsRegistry({ now: () => 0 });
  (metrics as unknown as { increment: (k: string, d?: number) => void }).increment("unknown_counter", 9);
  (metrics as unknown as { set: (k: string, v: number) => void }).set("unknown_gauge", 9);
  const snap = metrics.snapshot();
  assert.deepEqual(Object.keys(snap.counters).sort(), [...COUNTER_KEYS].sort());
  assert.deepEqual(Object.keys(snap.gauges).sort(), [...GAUGE_KEYS].sort());
  assert.equal((snap.counters as Record<string, number>).unknown_counter, undefined);
  assert.equal((snap.gauges as Record<string, number>).unknown_gauge, undefined);
});
