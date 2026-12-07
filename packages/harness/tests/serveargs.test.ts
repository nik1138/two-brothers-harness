/**
 * Focused CLI validation tests for `serve --port` and `serve --workers`.
 * Invalid values must be usage errors (exit 2) before any server is started.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { main, type CliIO } from "../src/cli.ts";

function makeIO(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-serve-args-"));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("waitFor timed out");
}

const invalidCases: ReadonlyArray<readonly [string, string]> = [
  ["--port", "0"],
  ["--port", "70000"],
  ["--port", "abc"],
  ["--workers", "0"],
  ["--workers", "abc"],
  ["--workers", "5000"],
];

for (const [flag, value] of invalidCases) {
  test(`serve rejects ${flag} ${value} with a usage error and exit 2`, async () => {
    const io = makeIO();
    const code = await main(["serve", flag, value], io);
    assert.equal(code, 2);
    assert.ok(
      io.err[0]?.startsWith(`[error] invalid ${flag.slice(2)}: ${value}`),
      io.err.join("\n"),
    );
    assert.ok(
      io.err.some((line) => line.startsWith("Usage: two-brothers serve")),
      io.err.join("\n"),
    );
    assert.ok(io.err.some((line) => line.includes("serve --help")), io.err.join("\n"));
    assert.equal(
      io.out.some((line) => line.includes("Two Brothers server on")),
      false,
      "invalid input must not start a server",
    );
  });
}

test("serve accepts boundary-valid --port and --workers values", async () => {
  await withTempDir(async (dir) => {
    const io = makeIO();
    const port = await freePort();
    const running = main(
      [
        "serve",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--workers",
        "1024",
        "--sessions-dir",
        dir,
      ],
      io,
    );
    try {
      await waitFor(() => io.out.some((line) => line.includes(`http://127.0.0.1:${port}`)));
    } finally {
      process.emit("SIGINT");
      assert.equal(await running, 0);
    }
    assert.equal(
      io.err.some((line) => line.startsWith("[error] invalid")),
      false,
      io.err.join("\n"),
    );
  });
});
