import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { main } from "../src/cli.ts";
import { formatRunShowHuman, formatRunShowMarkdown, showRun } from "../src/runhistory.ts";

function mkdtemp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tb-runsreport-"));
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

test("runsreport: markdown structure contains heading, summary table and timeline", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "r-md", at: 100 },
      { type: "tool_started", tool: "read_file", run_id: "r-md", at: 110 },
      { type: "tool_completed", tool: "read_file", status: "ok", run_id: "r-md", at: 111 },
      { type: "approval_requested", approval_id: "a1", action: "shell", run_id: "r-md", at: 112 },
      { type: "run_status", status: "completed", run_id: "r-md", at: 120 },
      { type: "run_end", status: "completed", run_id: "r-md", at: 120, usage: { input_tokens: 10, output_tokens: 5 } },
    ]);

    const { io, stdout, stderr } = captureIO();
    const code = await main(["runs", "show", "r-md", "--sessions-dir", root, "--format", "markdown"], io);
    assert.equal(code, 0);
    assert.equal(stderr.length, 0);
    const md = stdout.join("\n");
    assert.match(md, /^# Run r-md/m);
    assert.match(md, /- session: s1/);
    assert.match(md, /^## Summary/m);
    assert.match(md, /^\| status \| session \| started \| ended \| duration_s \| tool_calls \| approvals \| tokens \|/m);
    assert.match(md, /\| completed \| s1 \| .* \| .* \| 20 \| 1 \| 1 \|/);
    assert.match(md, /^## Timeline/m);
    assert.match(md, /^\| time \| type \| status\/evidence \|/m);
    assert.match(md, /\| .* \| run_status \| started \|/);
    assert.match(md, /\| .* \| tool_started \| read_file \|/);
    assert.match(md, /\| .* \| approval_requested \| shell \|/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runsreport: markdown escapes pipes, backticks and newlines in table cells", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "r-esc", at: 10 },
      { type: "tool_completed", tool: "t|`b", status: "ok\nx", run_id: "r-esc", at: 11 },
      { type: "run_error", message: "bad|pipe `tick`\nline2\r\nline3", run_id: "r-esc", at: 12 },
    ]);
    const { io, stdout, stderr } = captureIO();
    const code = await main(["runs", "show", "r-esc", "--sessions-dir", root, "--format", "markdown"], io);
    assert.equal(code, 0);
    assert.equal(stderr.length, 0);
    const md = stdout.join("\n");
    // No raw unescaped table-breaking pipes/backticks/newlines in table rows.
    const tableRows = md.split("\n").filter((l) => l.startsWith("| "));
    for (const row of tableRows) {
      // A valid row should not contain unescaped pipe inside a cell except separators.
      // Check no raw backtick remains.
      assert.equal(row.includes("`"), false, `backtick not escaped: ${row}`);
      assert.equal(row.includes("\n"), false);
    }
    assert.match(md, /bad\\\|pipe &#96;tick&#96;<br>line2<br>line3/);
    assert.match(md, /t\\\|&#96;b ok<br>x/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runsreport: --json alias is unchanged for runs show", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "r-json", at: 10 },
      { type: "run_end", status: "completed", run_id: "r-json", at: 12 },
    ]);
    const { io: io1, stdout: jsonFlag } = captureIO();
    const { io: io2, stdout: formatJson } = captureIO();
    assert.equal(await main(["runs", "show", "r-json", "--sessions-dir", root, "--json"], io1), 0);
    assert.equal(await main(["runs", "show", "r-json", "--sessions-dir", root, "--format", "json"], io2), 0);
    assert.equal(jsonFlag.join("\n"), formatJson.join("\n"));
    const detail = JSON.parse(jsonFlag.join("\n"));
    assert.deepEqual(Object.keys(detail).sort(), ["events", "limited", "run", "skipped_files"]);
    assert.equal(detail.run.run_id, "r-json");
    assert.equal(detail.limited, false);
    assert.equal(detail.skipped_files, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runsreport: --out writes atomically, refuses existing without --force, prints path", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "r-out", at: 10 },
      { type: "run_status", status: "completed", run_id: "r-out", at: 11 },
      { type: "run_end", status: "completed", run_id: "r-out", at: 11 },
    ]);
    const outPath = path.join(root, "reports", "run.md");
    const { io, stdout, stderr } = captureIO();
    const code = await main(["runs", "show", "r-out", "--sessions-dir", root, "--format", "markdown", "--out", outPath], io);
    assert.equal(code, 0);
    assert.equal(stderr.length, 0);
    assert.equal(stdout.length, 1);
    assert.equal(stdout[0], path.resolve(outPath));
    const written = fs.readFileSync(outPath, "utf-8");
    assert.match(written, /^# Run r-out/m);
    assert.match(written, /\| completed \| s1 \|/);

    // Refuse existing without --force.
    const { io: io2, stdout: out2, stderr: err2 } = captureIO();
    const code2 = await main(["runs", "show", "r-out", "--sessions-dir", root, "--format", "markdown", "--out", outPath], io2);
    assert.equal(code2, 1);
    assert.equal(out2.length, 0);
    assert.ok(err2.some((l) => l.includes("output file exists")));
    assert.equal(fs.readFileSync(outPath, "utf-8"), written);

    // Overwrite with --force.
    const { io: io3, stdout: out3, stderr: err3 } = captureIO();
    const code3 = await main(["runs", "show", "r-out", "--sessions-dir", root, "--format", "json", "--out", outPath, "--force"], io3);
    assert.equal(code3, 0);
    assert.equal(err3.length, 0);
    assert.equal(out3[0], path.resolve(outPath));
    const overwritten = JSON.parse(fs.readFileSync(outPath, "utf-8"));
    assert.equal(overwritten.run.run_id, "r-out");

    // No temp files left behind.
    const reportDirEntries = fs.readdirSync(path.dirname(outPath));
    assert.deepEqual(reportDirEntries, ["run.md"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runsreport: unknown format is exit 2 usage error", async () => {
  const root = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "completed", run_id: "r1", at: 1 },
      { type: "run_end", status: "completed", run_id: "r1", at: 1 },
    ]);
    const { io, stdout, stderr } = captureIO();
    const code = await main(["runs", "show", "r1", "--sessions-dir", root, "--format", "yaml"], io);
    assert.equal(code, 2);
    assert.equal(stdout.length, 0);
    assert.ok(stderr.some((l) => l.includes("unknown format") && l.includes("yaml")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runsreport: --out is read-only for the store", async () => {
  const root = mkdtemp();
  const outDir = mkdtemp();
  try {
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), [
      { type: "run_status", status: "completed", run_id: "r-ro", at: 10 },
      { type: "run_end", status: "completed", run_id: "r-ro", at: 10 },
    ]);
    const before = snapshotTree(root);
    const outPath = path.join(outDir, "report.md");
    const { io } = captureIO();
    const code = await main(["runs", "show", "r-ro", "--sessions-dir", root, "--format", "markdown", "--out", outPath], io);
    assert.equal(code, 0);
    const after = snapshotTree(root);
    assert.deepEqual(after, before);
    assert.ok(fs.existsSync(outPath));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("runsreport: markdown states limited/skipped_files/truncated honestly", async () => {
  const root = mkdtemp();
  try {
    const events: unknown[] = [{ type: "run_status", status: "started", run_id: "r-lim", at: 1 }];
    for (let i = 0; i < 5; i += 1) {
      events.push({ type: "tool_started", tool: `t${i}`, run_id: "r-lim", at: 2 + i });
    }
    events.push({ type: "run_status", status: "completed", run_id: "r-lim", at: 20 });
    events.push({ type: "run_end", status: "completed", run_id: "r-lim", at: 20 });
    writeJsonl(path.join(root, "runtime", "s1.events.jsonl"), events);

    const { io, stdout } = captureIO();
    const code = await main(["runs", "show", "r-lim", "--sessions-dir", root, "--format", "markdown", "--limit", "2"], io);
    assert.equal(code, 0);
    const md = stdout.join("\n");
    assert.match(md, /events: 8 \(showing 2\)/);
    assert.match(md, /truncated: true/);

    // limited/skipped_files via scan caps: create a small and over-cap file.
    const root2 = mkdtemp();
    try {
      const small = path.join(root2, "runtime", "small.events.jsonl");
      writeJsonl(small, [
        { type: "run_status", status: "completed", run_id: "r-small", at: 10 },
        { type: "run_end", status: "completed", run_id: "r-small", at: 10 },
      ]);
      const big = path.join(root2, "runtime", "big.events.jsonl");
      writeJsonl(big, [
        { type: "run_status", status: "completed", run_id: "r-big", at: 20, pad: "x".repeat(512) },
        { type: "run_end", status: "completed", run_id: "r-big", at: 20 },
      ]);
      const smallSize = fs.statSync(small).size;
      const scanDefaults = (await import("../src/runhistory.ts")).runHistoryScanDefaults;
      const prev = { ...scanDefaults };
      try {
        scanDefaults.maxFileBytes = smallSize + 1;
        scanDefaults.maxTotalBytes = 1024 * 1024;
        const { io: io2, stdout: out2 } = captureIO();
        const code2 = await main(["runs", "show", "r-small", "--sessions-dir", root2, "--format", "markdown"], io2);
        assert.equal(code2, 0);
        const md2 = out2.join("\n");
        assert.match(md2, /limited: true \(skipped_files=1\)/);
      } finally {
        Object.assign(scanDefaults, prev);
      }
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runsreport: out-of-range finite timestamps degrade to '-' in text and markdown", () => {
  const detail = {
    run: {
      run_id: "r-extreme",
      session: "s.jsonl",
      status: "completed",
      started_at: 1e15,
      ended_at: 1e15,
    },
    events: [{ type: "run_status", status: "completed", run_id: "r-extreme", at: 1e15 }],
    total_events: 1,
    truncated: false,
    limited: false,
    skipped_files: 0,
  };
  const text = formatRunShowHuman(detail);
  assert.match(text, /started_at: -/);
  assert.match(text, /ended_at: -/);
  assert.match(text, /- \[-\] run_status/);
  const markdown = formatRunShowMarkdown(detail);
  assert.match(markdown, /\| - \| - \| - \|/);
  assert.doesNotMatch(markdown, /Invalid time value/);
});
