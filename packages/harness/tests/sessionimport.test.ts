/**
 * `sessions import` (src/sessionimport.ts + CLI wiring).
 *
 * Covers: export-object round trip (sessionToJsonString -> import -> loadStrict,
 * transcript text preserved, dense seq 1..N), raw JSONL import with seq gaps
 * renumbered, invalid envelope/role/kind/payload refused with nothing written,
 * malformed JSON refused, existing target refused / --force replaces, dry-run
 * no write, live lock refused, layout handling (flat + dirs), JSON/exit codes,
 * and repeated import of the same file refused without --force.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { main, type CliIO } from "../src/cli.ts";
import { SessionStore } from "../src/session.ts";

function loadStrict(store: SessionStore): Array<Record<string, unknown>> {
  return store.loadStrict() as unknown as Array<Record<string, unknown>>;
}
import { SessionLayout } from "../src/sessionlayout.ts";
import { sessionToJsonString, type SessionSearchDoc } from "../src/sessionsearch.ts";

function makeIO(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-simport-"));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function env(seq: number, from: string, to: string, kind: string, payload: Record<string, unknown>): Record<string, unknown> {
  return {
    v: 1,
    id: `id-${seq}`,
    seq,
    ts: "2026-11-01T00:00:00Z",
    from,
    to,
    kind,
    payload,
  };
}

function sampleEnvelopes(): Record<string, unknown>[] {
  return [
    env(1, "user", "senior", "message", { text: "Plan the migration" }),
    env(2, "senior", "junior", "consult", { task: "t", ask: "a", expect: "proposal" }),
    env(3, "junior", "senior", "proposal", { title: "Plan", answer: "Use Valkey" }),
  ];
}

function exportDoc(envelopes: Record<string, unknown>[], name = "alpha.jsonl"): SessionSearchDoc {
  return {
    name,
    title: "Alpha task",
    events: envelopes as unknown as SessionSearchDoc["events"],
    workspace_id: null,
    updated: 1_700_000_000,
  };
}

function writeJsonExport(file: string, envelopes: Record<string, unknown>[], name = "alpha.jsonl"): void {
  const doc = exportDoc(envelopes, name);
  fs.writeFileSync(file, sessionToJsonString(doc, { exportedAt: "2026-11-01T00:00:00Z" }), "utf-8");
}

function writeJsonl(file: string, envelopes: Record<string, unknown>[]): void {
  fs.writeFileSync(file, envelopes.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf-8");
}

test("sessions import: export-object round trip preserves transcript and dense seq", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const input = path.join(dir, "export.json");
    const envelopes = sampleEnvelopes();
    // Intentionally non-dense seq in export to prove renumbering.
    envelopes[0].seq = 10;
    envelopes[1].seq = 20;
    envelopes[2].seq = 30;
    writeJsonExport(input, envelopes, "alpha.jsonl");

    const io = makeIO();
    const code = await main(
      ["sessions", "import", input, "--sessions-dir", sessionsDir, "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const payload = JSON.parse(io.out.join("\n")) as Record<string, unknown>;
    assert.equal(payload.ok, true);
    assert.equal(payload.name, "alpha.jsonl");
    assert.equal(payload.envelopes, 3);
    assert.equal(payload.renumbered, true);
    assert.equal(payload.dry_run, false);
    assert.equal(payload.replaced, false);

    const store = new SessionStore(path.join(sessionsDir, "alpha.jsonl"));
    const loaded = loadStrict(store) as Array<Record<string, unknown>>;
    assert.equal(loaded.length, 3);
    assert.deepEqual(loaded.map((m) => m.seq), [1, 2, 3]);
    assert.equal((loaded[0].payload as Record<string, unknown>).text, "Plan the migration");
    assert.equal((loaded[2].payload as Record<string, unknown>).answer, "Use Valkey");
  });
});

test("sessions import: raw JSONL with seq gaps is renumbered densely", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const input = path.join(dir, "raw.jsonl");
    writeJsonl(input, [
      env(1, "user", "senior", "message", { text: "A" }),
      env(5, "senior", "junior", "consult", { task: "t", ask: "a" }),
      env(9, "junior", "senior", "proposal", { title: "P", answer: "B" }),
    ]);

    const io = makeIO();
    const code = await main(
      ["sessions", "import", input, "--sessions-dir", sessionsDir, "--name", "renum", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const loaded = loadStrict(new SessionStore(path.join(sessionsDir, "renum.jsonl"))) as Array<Record<string, unknown>>;
    assert.deepEqual(loaded.map((m) => m.seq), [1, 2, 3]);
    assert.equal((loaded[0].payload as Record<string, unknown>).text, "A");
  });
});

test("sessions import: invalid envelope/role/kind/payload refused with nothing written", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const target = path.join(sessionsDir, "target.jsonl");

    const cases: Array<{ name: string; envelopes: unknown[] }> = [
      { name: "bad role", envelopes: [env(1, "admin", "senior", "message", { text: "x" })] },
      { name: "bad kind", envelopes: [env(1, "user", "senior", "nope", { text: "x" })] },
      { name: "bad payload", envelopes: [env(1, "user", "senior", "message", "not-object" as unknown as Record<string, unknown>)] },
      { name: "bad seq", envelopes: [{ ...env(1, "user", "senior", "message", { text: "x" }), seq: "1" }] },
      { name: "not object", envelopes: ["bad"] },
    ];

    for (const c of cases) {
      const input = path.join(dir, `${c.name.replace(/\s+/g, "-")}.json`);
      fs.writeFileSync(input, JSON.stringify({ name: "target.jsonl", envelopes: c.envelopes }), "utf-8");
      const io = makeIO();
      const code = await main(["sessions", "import", input, "--sessions-dir", sessionsDir, "--name", "target"], io);
      assert.equal(code, 1, `${c.name}: ${io.out.join("\n")}`);
      assert.equal(fs.existsSync(target), false, `${c.name}: target should not be written`);
      const errText = io.err.join("\n");
      assert.match(errText, /import validation failed|refusal|error/i, c.name);
      assert.doesNotMatch(errText, /secret-payload-should-not-leak/);
    }

    // Payload echo must not leak in issues.
    const input = path.join(dir, "leak.json");
    fs.writeFileSync(
      input,
      JSON.stringify({ envelopes: [env(1, "user", "senior", "message", { text: "secret-payload-should-not-leak" }), "bad"] }),
      "utf-8",
    );
    const io = makeIO();
    const code = await main(["sessions", "import", input, "--sessions-dir", sessionsDir, "--name", "target", "--json"], io);
    assert.equal(code, 1);
    const out = io.out.join("\n");
    assert.doesNotMatch(out, /secret-payload-should-not-leak/);
  });
});

test("sessions import: malformed JSON refused", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const input = path.join(dir, "bad.json");
    fs.writeFileSync(input, "{not json\n", "utf-8");
    const io = makeIO();
    const code = await main(["sessions", "import", input, "--sessions-dir", sessionsDir, "--json"], io);
    assert.equal(code, 1);
    assert.equal(fs.existsSync(path.join(sessionsDir)), false);
  });
});

test("sessions import: existing target refused, --force replaces atomically", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const target = path.join(sessionsDir, "alpha.jsonl");
    fs.writeFileSync(target, JSON.stringify(env(1, "user", "senior", "message", { text: "old" })) + "\n", "utf-8");

    const input = path.join(dir, "export.json");
    writeJsonExport(input, sampleEnvelopes(), "alpha.jsonl");

    const refused = makeIO();
    const refusedCode = await main(["sessions", "import", input, "--sessions-dir", sessionsDir, "--json"], refused);
    assert.equal(refusedCode, 1);
    const refusedPayload = JSON.parse(refused.out.join("\n")) as Record<string, unknown>;
    assert.equal(refusedPayload.ok, false);
    const old = loadStrict(new SessionStore(target)) as Array<Record<string, unknown>>;
    assert.equal((old[0].payload as Record<string, unknown>).text, "old");

    const forced = makeIO();
    const forcedCode = await main(
      ["sessions", "import", input, "--sessions-dir", sessionsDir, "--force", "--json"],
      forced,
    );
    assert.equal(forcedCode, 0, forced.err.join("\n"));
    const forcedPayload = JSON.parse(forced.out.join("\n")) as Record<string, unknown>;
    assert.equal(forcedPayload.ok, true);
    assert.equal(forcedPayload.replaced, true);
    const loaded = loadStrict(new SessionStore(target)) as Array<Record<string, unknown>>;
    assert.equal(loaded.length, 3);
    assert.equal((loaded[0].payload as Record<string, unknown>).text, "Plan the migration");
  });
});

test("sessions import: dry-run validates and reports without writing", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const input = path.join(dir, "export.json");
    writeJsonExport(input, sampleEnvelopes(), "alpha.jsonl");

    const io = makeIO();
    const code = await main(
      ["sessions", "import", input, "--sessions-dir", sessionsDir, "--dry-run", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const payload = JSON.parse(io.out.join("\n")) as Record<string, unknown>;
    assert.equal(payload.ok, true);
    assert.equal(payload.dry_run, true);
    assert.equal(payload.envelopes, 3);
    // Observation-only dry-run: no sessions dir or session file created.
    assert.equal(fs.existsSync(sessionsDir), false);
    assert.equal(fs.existsSync(path.join(sessionsDir, "alpha.jsonl")), false);
  });
});

test("sessions import: live lock refused", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const layout = new SessionLayout(sessionsDir);
    const release = layout.acquireWriterLock("test-writer");
    try {
      const input = path.join(dir, "export.json");
      writeJsonExport(input, sampleEnvelopes(), "alpha.jsonl");
      const io = makeIO();
      const code = await main(["sessions", "import", input, "--sessions-dir", sessionsDir, "--json"], io);
      assert.equal(code, 1);
      const payload = JSON.parse(io.out.join("\n")) as Record<string, unknown>;
      assert.equal(payload.ok, false);
      assert.equal(fs.existsSync(path.join(sessionsDir, "alpha.jsonl")), false);
    } finally {
      release();
    }
  });
});

test("sessions import: layout handling (flat + dirs)", async () => {
  await withTempDir(async (dir) => {
    // Flat layout (default, no .layout.json)
    const flatDir = path.join(dir, "flat");
    const input = path.join(dir, "export.json");
    writeJsonExport(input, sampleEnvelopes(), "alpha.jsonl");
    const flatIO = makeIO();
    const flatCode = await main(["sessions", "import", input, "--sessions-dir", flatDir, "--json"], flatIO);
    assert.equal(flatCode, 0, flatIO.err.join("\n"));
    const flatPayload = JSON.parse(flatIO.out.join("\n")) as Record<string, unknown>;
    assert.equal(flatPayload.layout, "flat");
    assert.equal(fs.existsSync(path.join(flatDir, "alpha.jsonl")), true);

    // Dirs layout
    const dirsDir = path.join(dir, "dirs");
    fs.mkdirSync(dirsDir, { recursive: true });
    fs.writeFileSync(path.join(dirsDir, ".layout.json"), JSON.stringify({ version: 1, layout: "dirs" }), "utf-8");
    const dirsIO = makeIO();
    const dirsCode = await main(["sessions", "import", input, "--sessions-dir", dirsDir, "--json"], dirsIO);
    assert.equal(dirsCode, 0, dirsIO.err.join("\n"));
    const dirsPayload = JSON.parse(dirsIO.out.join("\n")) as Record<string, unknown>;
    assert.equal(dirsPayload.layout, "dirs");
    const importedPath = String(dirsPayload.path);
    assert.match(importedPath.replace(/\\/g, "/"), /\/session\.jsonl$/);
    assert.equal(fs.existsSync(path.join(dirsDir, "alpha.jsonl")), false);
    const loaded = loadStrict(new SessionStore(importedPath)) as Array<Record<string, unknown>>;
    assert.equal(loaded.length, 3);
  });
});

test("sessions import: JSON/exit codes and usage errors", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const input = path.join(dir, "export.json");
    writeJsonExport(input, sampleEnvelopes(), "alpha.jsonl");

    // Missing file arg -> usage (exit 2)
    const usageIO = makeIO();
    const usageCode = await main(["sessions", "import", "--sessions-dir", sessionsDir], usageIO);
    assert.equal(usageCode, 2);

    // Missing input file -> usage/refusal depending; we treat unreadable as usage
    const missingIO = makeIO();
    const missingCode = await main(["sessions", "import", path.join(dir, "nope.json"), "--sessions-dir", sessionsDir, "--json"], missingIO);
    assert.notEqual(missingCode, 0);
    const missingPayload = JSON.parse(missingIO.out.join("\n")) as Record<string, unknown>;
    assert.equal(missingPayload.ok, false);
  });
});

test("sessions import: repeated import of same file is refused without --force", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const input = path.join(dir, "export.json");
    writeJsonExport(input, sampleEnvelopes(), "alpha.jsonl");

    const first = makeIO();
    assert.equal(await main(["sessions", "import", input, "--sessions-dir", sessionsDir, "--json"], first), 0, first.err.join("\n"));
    const second = makeIO();
    const code = await main(["sessions", "import", input, "--sessions-dir", sessionsDir, "--json"], second);
    assert.equal(code, 1);
    const payload = JSON.parse(second.out.join("\n")) as Record<string, unknown>;
    assert.equal(payload.ok, false);
    assert.match(String(payload.error), /already exists|--force/);
  });
});

test("sessions import: dry-run in dirs layout is observation-only", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionsDir, ".layout.json"),
      JSON.stringify({ version: 1, layout: "dirs" }),
      "utf-8",
    );
    const input = path.join(dir, "export.json");
    writeJsonExport(input, sampleEnvelopes(), "alpha.jsonl");

    const io = makeIO();
    const code = await main(
      ["sessions", "import", input, "--sessions-dir", sessionsDir, "--dry-run", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const payload = JSON.parse(io.out.join("\n")) as Record<string, unknown>;
    assert.equal(payload.ok, true);
    assert.equal(payload.dry_run, true);
    assert.equal(payload.layout, "dirs");
    assert.match(String(payload.path).replace(/\\/g, "/"), /\/_global\/alpha\/session\.jsonl$/);

    // No session tree created by dry-run.
    assert.equal(fs.existsSync(path.join(sessionsDir, "_global")), false);
    assert.equal(fs.existsSync(String(payload.path)), false);

    // A subsequent real import still works.
    const real = makeIO();
    const realCode = await main(
      ["sessions", "import", input, "--sessions-dir", sessionsDir, "--json"],
      real,
    );
    assert.equal(realCode, 0, real.err.join("\n"));
    const realPayload = JSON.parse(real.out.join("\n")) as Record<string, unknown>;
    assert.equal(realPayload.ok, true);
    assert.equal(realPayload.dry_run, false);
    assert.equal(fs.existsSync(String(realPayload.path)), true);
  });
});

test("sessions import: dry-run does not create missing sessions dir", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "missing-sessions");
    const input = path.join(dir, "export.json");
    writeJsonExport(input, sampleEnvelopes(), "alpha.jsonl");

    const io = makeIO();
    const code = await main(
      ["sessions", "import", input, "--sessions-dir", sessionsDir, "--dry-run", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const payload = JSON.parse(io.out.join("\n")) as Record<string, unknown>;
    assert.equal(payload.ok, true);
    assert.equal(payload.dry_run, true);
    // Observation-only: the sessions dir itself must not be created.
    assert.equal(fs.existsSync(sessionsDir), false);
  });
});

test("sessions import: rejects non-positive seq", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const badSeqs = [0, -1];
    for (const seq of badSeqs) {
      const input = path.join(dir, `seq-${seq}.json`);
      fs.writeFileSync(
        input,
        JSON.stringify({ envelopes: [{ ...env(1, "user", "senior", "message", { text: "x" }), seq }] }),
        "utf-8",
      );
      const io = makeIO();
      const code = await main(["sessions", "import", input, "--sessions-dir", sessionsDir, "--json"], io);
      assert.equal(code, 1, `seq ${seq}`);
      const payload = JSON.parse(io.out.join("\n")) as Record<string, unknown>;
      assert.equal(payload.ok, false);
      assert.match(JSON.stringify(payload.issues), /positive integer/);
      assert.equal(fs.existsSync(path.join(sessionsDir, "alpha.jsonl")), false);
    }
  });
});

test("sessions import: rejects prototype-pollution keys anywhere in envelope", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const input = path.join(dir, "proto.json");
    // __proto__ as an own property via JSON.parse
    const envelope = JSON.parse(
      '{"v":1,"id":"id-1","seq":1,"ts":"2026-11-01T00:00:00Z","from":"user","to":"senior","kind":"message","payload":{"text":"x","__proto__":{"polluted":true}}}',
    ) as Record<string, unknown>;
    fs.writeFileSync(input, JSON.stringify({ envelopes: [envelope] }), "utf-8");

    const io = makeIO();
    const code = await main(
      ["sessions", "import", input, "--sessions-dir", sessionsDir, "--name", "target", "--json"],
      io,
    );
    assert.equal(code, 1, io.out.join("\n"));
    const payload = JSON.parse(io.out.join("\n")) as Record<string, unknown>;
    assert.equal(payload.ok, false);
    assert.match(JSON.stringify(payload.issues), /forbidden key/);
    assert.equal(fs.existsSync(path.join(sessionsDir, "target.jsonl")), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});
