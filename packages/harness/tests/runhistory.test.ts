import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { main } from "../src/cli.ts";
import { listRuns, showRun } from "../src/runhistory.ts";

function mkdtemp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tb-runs-"));
}

function captureIO() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      log: (msg = "") => stdout.push(String(msg)),
      error: (msg = "") => stderr.push(String(msg)),
    },
    stdout,
    stderr,
  };
}

function writeJsonl(file: string, lines: unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
}

function writeRaw(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf-8");
}

function snapshotTree(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        out.push(rel + "/");
        walk(full);
      } else if (entry.isFile()) {
        out.push(rel + ":" + fs.readFileSync(full, "utf-8"));
      }
    }
  };
  walk(root);
  out.sort();
  return out;
}

test("runhistory: flat layout list/show, newest first, derived fields", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "alpha.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "run-1", at: 100 },
      { type: "tool_started", tool: "read_file", run_id: "run-1", at: 110 },
      { type: "tool_completed", tool: "read_file", status: "ok", run_id: "run-1", at: 111 },
      { type: "approval_requested", approval_id: "a1", action: "shell", run_id: "run-1", at: 112 },
      { type: "run_status", status: "completed", run_id: "run-1", at: 120 },
      { type: "run_end", status: "completed", run_id: "run-1", at: 120, usage: { input_tokens: 10, output_tokens: 5 } },
    ]);
    writeJsonl(path.join(root, "runtime", "beta.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "run-2", at: 200 },
      { type: "run_status", status: "failed", run_id: "run-2", at: 210 },
      { type: "run_error", message: "boom", run_id: "run-2", at: 210 },
      { type: "run_end", status: "failed", run_id: "run-2", at: 210 },
    ]);

    const runs = listRuns({ sessionsDir: root });
    assert.equal(runs.length, 2);
    assert.equal(runs[0].run_id, "run-2"); // newest first
    assert.equal(runs[0].session, "beta.events.jsonl".replace(/\.events\.jsonl$/, "") ? "beta" : "beta");
    assert.equal(runs[0].status, "failed");
    assert.equal(runs[1].run_id, "run-1");
    assert.equal(runs[1].session, "alpha");
    assert.equal(runs[1].status, "completed");
    assert.equal(runs[1].tools, 1);
    assert.equal(runs[1].approvals, 1);
    assert.deepEqual(runs[1].tokens, { input_tokens: 10, output_tokens: 5 });
    assert.equal(runs[1].duration_s, 20);

    const detail = showRun({ sessionsDir: root, runId: "run-1" });
    assert.ok(detail);
    assert.equal(detail.run.run_id, "run-1");
    assert.equal(detail.total_events, 6);
    assert.equal(detail.events.length, 6);
    assert.equal(detail.truncated, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runhistory: dirs layout sidecar is read", async () => {
  const root = mkdtemp();
  try {
    // directory layout: <root>/<project>/<stem>/events.jsonl
    const sessionDir = path.join(root, "proj-abc123", "mysession");
    writeJsonl(path.join(sessionDir, "events.jsonl"), [
      { type: "run_status", status: "started", run_id: "run-d1", at: 50 },
      { type: "tool_started", tool: "shell", run_id: "run-d1", at: 51 },
      { type: "run_status", status: "completed", run_id: "run-d1", at: 60 },
      { type: "run_end", status: "completed", run_id: "run-d1", at: 60, usage: { total_tokens: 7 } },
    ]);
    // presence of session.jsonl makes it a normal dir session; not required by listEventSessions
    writeJsonl(path.join(sessionDir, "session.jsonl"), [{ seq: 1, from: "user", to: "senior", kind: "task", payload: {} }]);

    const runs = listRuns({ sessionsDir: root });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].run_id, "run-d1");
    assert.equal(runs[0].session, "mysession.jsonl");
    assert.equal(runs[0].status, "completed");
    assert.equal(runs[0].tools, 1);
    assert.deepEqual(runs[0].tokens, { total_tokens: 7 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runhistory: torn trailing line and malformed interior line are tolerated", async () => {
  const root = mkdtemp();
  try {
    const file = path.join(root, "runtime", "s1.events.jsonl");
    const good1 = JSON.stringify({ type: "run_status", status: "started", run_id: "run-t", at: 1 });
    const good2 = JSON.stringify({ type: "run_status", status: "completed", run_id: "run-t", at: 2 });
    const good3 = JSON.stringify({ type: "run_end", status: "completed", run_id: "run-t", at: 2 });
    writeRaw(file, good1 + "\n{not-json\n" + good2 + "\n" + good3 + "\n{\"torn\":");
    const runs = listRuns({ sessionsDir: root });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].run_id, "run-t");
    assert.equal(runs[0].status, "completed");
    const detail = showRun({ sessionsDir: root, runId: "run-t" });
    assert.ok(detail);
    // malformed interior skipped, torn tail ignored => 3 good events
    assert.equal(detail.total_events, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runhistory: filters and limits", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "completed", run_id: "r1", at: 10 },
      { type: "run_end", status: "completed", run_id: "r1", at: 10 },
      { type: "run_status", status: "failed", run_id: "r2", at: 20 },
      { type: "run_end", status: "failed", run_id: "r2", at: 20 },
    ]);
    writeJsonl(path.join(root, "runtime", "s2.events.jsonl"), [
      { type: "run_status", status: "completed", run_id: "r3", at: 30 },
      { type: "run_end", status: "completed", run_id: "r3", at: 30 },
    ]);

    const bySession = listRuns({ sessionsDir: root, session: "s1" });
    assert.deepEqual(bySession.map((r) => r.run_id).sort(), ["r1", "r2"]);

    const byStatus = listRuns({ sessionsDir: root, status: "completed" });
    assert.deepEqual(byStatus.map((r) => r.run_id), ["r3", "r1"]); // newest first

    const limited = listRuns({ sessionsDir: root, limit: 1 });
    assert.equal(limited.length, 1);
    assert.equal(limited[0].run_id, "r3");

    const detail = showRun({ sessionsDir: root, runId: "r1", limit: 1 });
    assert.ok(detail);
    assert.equal(detail.total_events, 2);
    assert.equal(detail.events.length, 1);
    assert.equal(detail.truncated, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runhistory: unknown id returns null / CLI exits 1", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "completed", run_id: "r1", at: 10 },
      { type: "run_end", status: "completed", run_id: "r1", at: 10 },
    ]);
    assert.equal(showRun({ sessionsDir: root, runId: "missing" }), null);

    const { io, stdout, stderr } = captureIO();
    const code = await main(["runs", "show", "missing", "--sessions-dir", root], io);
    assert.equal(code, 1);
    assert.ok(stderr.some((l) => l.includes("run missing not found")));
    assert.equal(stdout.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runhistory: missing store is honest empty list exit 0", async () => {
  const root = path.join(os.tmpdir(), "tb-runs-missing-" + Date.now() + "-" + Math.random().toString(16).slice(2));
  try {
    assert.equal(fs.existsSync(root), false);
    const runs = listRuns({ sessionsDir: root });
    assert.deepEqual(runs, []);
    const { io, stdout, stderr } = captureIO();
    const code = await main(["runs", "list", "--sessions-dir", root], io);
    assert.equal(code, 0);
    assert.equal(stderr.length, 0);
    assert.ok(stdout.some((l) => l.includes("no runs")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runhistory: JSON shape is stable and pure", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "r1", at: 10 },
      { type: "tool_started", tool: "read_file", run_id: "r1", at: 11 },
      { type: "run_end", status: "completed", run_id: "r1", at: 12, usage: { input_tokens: 1 } },
    ]);

    const { io: io1, stdout: out1 } = captureIO();
    const code1 = await main(["runs", "list", "--sessions-dir", root, "--json"], io1);
    assert.equal(code1, 0);
    const list = JSON.parse(out1.join("\n"));
    assert.ok(Array.isArray(list));
    assert.equal(list.length, 1);
    assert.equal(list[0].run_id, "r1");
    assert.equal(list[0].session, "s1");
    assert.equal(list[0].status, "completed");
    assert.equal(list[0].tools, 1);
    assert.deepEqual(list[0].tokens, { input_tokens: 1 });
    // no invented fields
    assert.equal(list[0].mode, undefined);

    const { io: io2, stdout: out2 } = captureIO();
    const code2 = await main(["runs", "show", "r1", "--sessions-dir", root, "--json"], io2);
    assert.equal(code2, 0);
    const detail = JSON.parse(out2.join("\n"));
    assert.ok(detail.run);
    assert.ok(Array.isArray(detail.events));
    assert.equal(detail.run.run_id, "r1");
    assert.equal(detail.events.length, 3);
    // JSON mode pure - events are raw objects
    assert.equal(detail.events[0].type, "run_status");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runhistory: read-only - no writes or new dirs", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "completed", run_id: "r1", at: 10 },
      { type: "run_end", status: "completed", run_id: "r1", at: 10 },
    ]);
    const before = snapshotTree(root);
    await main(["runs", "list", "--sessions-dir", root, "--json"], captureIO().io);
    await main(["runs", "show", "r1", "--sessions-dir", root, "--json"], captureIO().io);
    await main(["runs", "show", "missing", "--sessions-dir", root, "--json"], captureIO().io);
    const after = snapshotTree(root);
    assert.deepEqual(after, before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runhistory: started with no terminal is running", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "r-live", at: 10 },
      { type: "tool_started", tool: "shell", run_id: "r-live", at: 11 },
    ]);
    const runs = listRuns({ sessionsDir: root });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, "running");
    assert.equal(runs[0].ended_at, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
