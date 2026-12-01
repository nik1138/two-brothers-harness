/**
 * `sessions repair` — explicit, safe repair of one torn trailing JSONL record.
 *
 * Hermetic filesystem + CLI tests. No network, no sleeps. Every refusal case
 * asserts the session file stays byte-identical.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { main, type CliIO } from "../src/cli.ts";
import { SessionStore } from "../src/session.ts";
import {
  SESSION_LOCK_FILE,
  SessionLayout,
} from "../src/sessionlayout.ts";
import { repairSession } from "../src/sessionrepair.ts";

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "two-brothers-sessionrepair-"));
}

function cleanup(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}

function cliIO(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

function writeText(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf-8");
}

function writeLiveLock(root: string): string {
  const lockPath = path.join(root, SESSION_LOCK_FILE);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    lockPath,
    JSON.stringify(
      { owner: "test-writer", pid: process.pid, created: new Date().toISOString(), nonce: "deadbeef" },
      null,
      2,
    ) + "\n",
    "utf-8",
  );
  return lockPath;
}

function writeStaleLock(root: string): string {
  const lockPath = path.join(root, SESSION_LOCK_FILE);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    lockPath,
    JSON.stringify({ owner: "stale", pid: 2_147_483_647, created: "2000-01-01T00:00:00.000Z" }, null, 2) +
      "\n",
    "utf-8",
  );
  return lockPath;
}

const GOOD_1 = '{"seq":1,"kind":"message","from":"user","to":"senior","payload":{"text":"hi"}}';
const GOOD_2 = '{"seq":2,"kind":"message","from":"senior","to":"user","payload":{"text":"ok"}}';

test("flat torn trailing repair: repairs and session becomes loadStrict/list-able", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "demo.jsonl");
    writeText(file, `${GOOD_1}\n${GOOD_2}\n{"seq":3,"kind":"message"`);

    const before = fs.readFileSync(file);
    const result = repairSession(sessionsDir, "demo.jsonl", {});
    assert.equal(result.ok, true);
    assert.equal(result.repaired, true);
    assert.equal(result.layout, "flat");
    assert.equal(result.name, "demo.jsonl");
    assert.ok(result.dropped_bytes > 0);
    assert.equal(result.reason, "ok");
    assert.notDeepEqual(fs.readFileSync(file), before);

    const store = new SessionStore(file);
    const events = store.loadStrict();
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((e) => e.seq), [1, 2]);

    const listIO = cliIO();
    const listCode = await main(["sessions", "--json", "--sessions-dir", sessionsDir], listIO);
    assert.equal(listCode, 0);
    const listings = JSON.parse(listIO.out.join("\n"));
    assert.equal(listings.length, 1);
    assert.equal(listings[0].name, "demo.jsonl");
    assert.equal(listings[0].envelopes, 2);
  } finally {
    cleanup(root);
  }
});

test("directory layout: torn trailing repair works for <project>/<stem>/session.jsonl", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const sessionPath = path.join(sessionsDir, "proj-a1b2c3d4", "demo", "session.jsonl");
    writeText(sessionPath, `${GOOD_1}\n{"broken":`);

    const result = repairSession(sessionsDir, "demo.jsonl", {});
    assert.equal(result.ok, true);
    assert.equal(result.repaired, true);
    assert.equal(result.layout, "dirs");
    assert.equal(path.resolve(result.path), path.resolve(sessionPath));
    const events = new SessionStore(sessionPath).loadStrict();
    assert.equal(events.length, 1);
    assert.equal(events[0].seq, 1);
  } finally {
    cleanup(root);
  }
});

test("clean session is a no-op (exit 0 / ok, nothing to repair)", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "clean.jsonl");
    const body = `${GOOD_1}\n${GOOD_2}\n`;
    writeText(file, body);
    const before = fs.readFileSync(file);

    const result = repairSession(sessionsDir, "clean.jsonl", {});
    assert.equal(result.ok, true);
    assert.equal(result.repaired, false);
    assert.equal(result.dropped_bytes, 0);
    assert.equal(result.reason, "nothing-to-repair");
    assert.deepEqual(fs.readFileSync(file), before);

    const io = cliIO();
    const code = await main(["sessions", "repair", "clean", "--sessions-dir", sessionsDir], io);
    assert.equal(code, 0);
    assert.match(io.out.join("\n"), /nothing to repair/i);
  } finally {
    cleanup(root);
  }
});

test("interior corruption is refused byte-identical", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "bad.jsonl");
    writeText(file, `${GOOD_1}\n{broken\n${GOOD_2}\n`);
    const before = fs.readFileSync(file);

    const result = repairSession(sessionsDir, "bad.jsonl", {});
    assert.equal(result.ok, false);
    assert.equal(result.repaired, false);
    assert.equal(result.reason, "interior-corruption");
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("multiple bad lines are refused byte-identical", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "multi.jsonl");
    // two bad lines: one interior, one trailing fragment -> interior parse throws first
    writeText(file, `${GOOD_1}\n{bad1\n{bad2`);
    const before = fs.readFileSync(file);

    const result = repairSession(sessionsDir, "multi.jsonl", {});
    assert.equal(result.ok, false);
    assert.equal(result.repaired, false);
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("empty and only-newline files are no-op", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const empty = path.join(sessionsDir, "empty.jsonl");
    const nl = path.join(sessionsDir, "nl.jsonl");
    writeText(empty, "");
    writeText(nl, "\n\n");

    for (const name of ["empty.jsonl", "nl.jsonl"]) {
      const file = path.join(sessionsDir, name);
      const before = fs.readFileSync(file);
      const result = repairSession(sessionsDir, name, {});
      assert.equal(result.ok, true);
      assert.equal(result.repaired, false);
      assert.equal(result.reason, "nothing-to-repair");
      assert.deepEqual(fs.readFileSync(file), before);
    }
  } finally {
    cleanup(root);
  }
});

test("single torn line with no good prefix is refused byte-identical", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "only-bad.jsonl");
    writeText(file, '{"broken":');
    const before = fs.readFileSync(file);

    const result = repairSession(sessionsDir, "only-bad.jsonl", {});
    assert.equal(result.ok, false);
    assert.equal(result.repaired, false);
    assert.equal(result.dropped_bytes, 0);
    assert.equal(result.reason, "no-good-lines");
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("whitespace plus single torn line is refused byte-identical", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "ws-bad.jsonl");
    writeText(file, "\n \n{\"broken\":\n");
    const before = fs.readFileSync(file);

    const result = repairSession(sessionsDir, "ws-bad.jsonl", {});
    assert.equal(result.ok, false);
    assert.equal(result.repaired, false);
    assert.equal(result.dropped_bytes, 0);
    assert.equal(result.reason, "no-good-lines");
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("dry-run of no-good-lines case is refused and writes nothing", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "only-bad.jsonl");
    writeText(file, '{"broken":');
    const before = fs.readFileSync(file);

    const io = cliIO();
    const code = await main(
      ["sessions", "repair", "only-bad", "--sessions-dir", sessionsDir, "--dry-run", "--json"],
      io,
    );
    assert.equal(code, 1);
    const payload = JSON.parse(io.out.join("\n"));
    assert.equal(payload.ok, false);
    assert.equal(payload.repaired, false);
    assert.equal(payload.reason, "no-good-lines");
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("CRLF torn trailing is repaired", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "crlf.jsonl");
    writeText(file, `${GOOD_1}\r\n${GOOD_2}\r\n{"seq":3,`);

    const result = repairSession(sessionsDir, "crlf.jsonl", {});
    assert.equal(result.ok, true);
    assert.equal(result.repaired, true);
    assert.ok(result.dropped_bytes > 0);
    const events = new SessionStore(file).loadStrict();
    assert.deepEqual(events.map((e) => e.seq), [1, 2]);
  } finally {
    cleanup(root);
  }
});

test("no-final-newline valid file is a no-op", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "nonl.jsonl");
    writeText(file, `${GOOD_1}\n${GOOD_2}`); // valid JSON, missing final \n
    const before = fs.readFileSync(file);

    const result = repairSession(sessionsDir, "nonl.jsonl", {});
    assert.equal(result.ok, true);
    assert.equal(result.repaired, false);
    assert.equal(result.reason, "nothing-to-repair");
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("dry-run reports planned repair and writes nothing", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "demo.jsonl");
    const torn = `${GOOD_1}\n{"seq":2,"broken`;
    writeText(file, torn);
    const before = fs.readFileSync(file);

    const io = cliIO();
    const code = await main(
      ["sessions", "repair", "demo", "--sessions-dir", sessionsDir, "--dry-run", "--json"],
      io,
    );
    assert.equal(code, 0);
    const payload = JSON.parse(io.out.join("\n"));
    assert.equal(payload.ok, true);
    assert.equal(payload.repaired, true);
    assert.equal(payload.dry_run, true);
    assert.ok(payload.dropped_bytes > 0);
    assert.equal(payload.name, "demo.jsonl");
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("live writer lock is refused and nothing is written", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "demo.jsonl");
    writeText(file, `${GOOD_1}\n{"broken":`);
    writeLiveLock(sessionsDir);
    const before = fs.readFileSync(file);

    const result = repairSession(sessionsDir, "demo.jsonl", {});
    assert.equal(result.ok, false);
    assert.equal(result.repaired, false);
    assert.equal(result.reason, "live-writer-lock");
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("stale writer lock may proceed", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "demo.jsonl");
    writeText(file, `${GOOD_1}\n{"broken":`);
    writeStaleLock(sessionsDir);

    const result = repairSession(sessionsDir, "demo.jsonl", {});
    assert.equal(result.ok, true);
    assert.equal(result.repaired, true);
  } finally {
    cleanup(root);
  }
});

test("concurrent write during repair is refused and file left unchanged by repair", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "demo.jsonl");
    const torn = `${GOOD_1}\n{"broken":`;
    writeText(file, torn);
    const concurrent = `${GOOD_1}\n${GOOD_2}\n{"seq":3,"broken":`;

    const result = repairSession(sessionsDir, "demo.jsonl", {
      beforeWrite: () => {
        fs.writeFileSync(file, concurrent, "utf-8");
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.repaired, false);
    assert.equal(result.reason, "concurrent-write");
    assert.equal(fs.readFileSync(file, "utf-8"), concurrent);
  } finally {
    cleanup(root);
  }
});

test("recent malformed writer lock is refused (acquire semantics)", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "demo.jsonl");
    writeText(file, `${GOOD_1}\n{"broken":`);
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(path.join(sessionsDir, SESSION_LOCK_FILE), "not-json", "utf-8");
    const before = fs.readFileSync(file);

    const result = repairSession(sessionsDir, "demo.jsonl", {});
    assert.equal(result.ok, false);
    assert.equal(result.repaired, false);
    assert.equal(result.reason, "live-writer-lock");
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    cleanup(root);
  }
});

test("JSON output shape and exit codes", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "demo.jsonl");
    writeText(file, `${GOOD_1}\n{"broken":`);

    const okIO = cliIO();
    const okCode = await main(["sessions", "repair", "demo", "--sessions-dir", sessionsDir, "--json"], okIO);
    assert.equal(okCode, 0);
    const ok = JSON.parse(okIO.out.join("\n"));
    assert.deepEqual(Object.keys(ok).sort(), [
      "dropped_bytes",
      "dry_run",
      "layout",
      "name",
      "ok",
      "path",
      "reason",
      "repaired",
    ]);
    assert.equal(ok.ok, true);
    assert.equal(ok.repaired, true);
    assert.equal(ok.dry_run, false);
    assert.equal(ok.layout, "flat");
    assert.equal(typeof ok.path, "string");
    assert.ok(ok.dropped_bytes > 0);

    // unknown -> exit 1, ok=false
    const missingIO = cliIO();
    const missingCode = await main(
      ["sessions", "repair", "nope", "--sessions-dir", sessionsDir, "--json"],
      missingIO,
    );
    assert.equal(missingCode, 1);
    const missing = JSON.parse(missingIO.out.join("\n"));
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "unknown-session");
    assert.equal(missing.repaired, false);

    // usage error: missing name -> exit 2
    const usageIO = cliIO();
    const usageCode = await main(["sessions", "repair", "--sessions-dir", sessionsDir], usageIO);
    assert.equal(usageCode, 2);
  } finally {
    cleanup(root);
  }
});

test("deterministic repeated run: second repair is a no-op", () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const file = path.join(sessionsDir, "demo.jsonl");
    writeText(file, `${GOOD_1}\n{"broken":`);

    const first = repairSession(sessionsDir, "demo.jsonl", {});
    assert.equal(first.ok, true);
    assert.equal(first.repaired, true);
    const after = fs.readFileSync(file);

    const second = repairSession(sessionsDir, "demo.jsonl", {});
    assert.equal(second.ok, true);
    assert.equal(second.repaired, false);
    assert.equal(second.reason, "nothing-to-repair");
    assert.equal(second.dropped_bytes, 0);
    assert.deepEqual(fs.readFileSync(file), after);
  } finally {
    cleanup(root);
  }
});
