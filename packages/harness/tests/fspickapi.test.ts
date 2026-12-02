import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createServer, type ServerHandle } from "../src/server.ts";
import { PickDirectoryError, type PickDirectoryOutcome } from "../src/fspick.ts";

interface RunningServer {
  base: string;
  handle: ServerHandle;
  close(): Promise<void>;
}

async function startServer(
  pickDirectory: (options: {
    initialPath?: string;
    signal?: AbortSignal;
  }) => Promise<PickDirectoryOutcome>,
): Promise<RunningServer & { root: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-fspick-api-"));
  const sessionsDir = path.join(root, "sessions");
  const handle = createServer({ webDist: null, sessionsDir, pickDirectory });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    handle,
    root,
    close: async () => {
      await handle.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

async function api<T = unknown>(
  base: string,
  route: string,
  method = "GET",
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const res = await fetch(base + route, init);
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed as T };
}

test("POST /api/fs/pick-directory: 200 path and forwards initial_path", async () => {
  const seen: Array<{ initialPath?: string; signal?: AbortSignal }> = [];
  const server = await startServer(async (options) => {
    seen.push(options);
    return { path: "C:\\picked\\workspace" };
  });
  try {
    const res = await api<{ path: string }>(server.base, "/api/fs/pick-directory", "POST", {
      initial_path: "C:\\start\\here",
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { path: "C:\\picked\\workspace" });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].initialPath, "C:\\start\\here");
    assert.ok(seen[0].signal !== undefined, "the route must pass an AbortSignal");
  } finally {
    await server.close();
  }
});

test("POST /api/fs/pick-directory: 200 cancelled", async () => {
  const server = await startServer(async () => ({ cancelled: true as const }));
  try {
    const res = await api<{ cancelled: boolean }>(server.base, "/api/fs/pick-directory", "POST", {});
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { cancelled: true });
  } finally {
    await server.close();
  }
});

test("POST /api/fs/pick-directory: 409 concurrent while dialog in flight", async () => {
  let resolveFirst!: (value: PickDirectoryOutcome) => void;
  const first = new Promise<PickDirectoryOutcome>((resolve) => { resolveFirst = resolve; });
  let calls = 0;
  const server = await startServer(async () => {
    calls += 1;
    if (calls === 1) return first;
    return { path: "C:\\second" };
  });
  try {
    const p1 = api(server.base, "/api/fs/pick-directory", "POST", {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = await api<{ detail: string }>(server.base, "/api/fs/pick-directory", "POST", {});
    assert.equal(second.status, 409);
    assert.equal(second.body.detail, "a system folder dialog is already open");
    resolveFirst({ path: "C:\\first" });
    const firstRes = await p1;
    assert.equal(firstRes.status, 200);
    assert.deepEqual(firstRes.body, { path: "C:\\first" });
  } finally {
    try { resolveFirst({ cancelled: true }); } catch { /* ignore */ }
    await server.close();
  }
});

test("POST /api/fs/pick-directory/cancel: 200 aborts the active pick and releases single-flight", async () => {
  let resolveAborted!: (value: PickDirectoryOutcome) => void;
  const aborted = new Promise<PickDirectoryOutcome>((resolve) => {
    resolveAborted = resolve;
  });
  // Hold the aborted pick's unwind open: the test needs to observe the server
  // slot in the window where the dialog is cancelled but the pick request has
  // not settled yet.
  let releaseUnwind!: () => void;
  const unwind = new Promise<void>((resolve) => {
    releaseUnwind = resolve;
  });
  let pickSettled = false;
  let firstSignal: AbortSignal | undefined;
  let calls = 0;
  const server = await startServer(async (options) => {
    calls += 1;
    if (calls > 1) return { path: "C:\\after-cancel" };
    firstSignal = options.signal;
    if (options.signal === undefined) {
      // Without a signal the route could not cancel, so park forever.
      return aborted;
    }
    if (options.signal.aborted) {
      pickSettled = true;
      resolveAborted({ cancelled: true });
    } else {
      options.signal.addEventListener(
        "abort",
        () => {
          void unwind.then(() => {
            pickSettled = true;
            resolveAborted({ cancelled: true });
          });
        },
        { once: true },
      );
    }
    return aborted;
  });
  try {
    // No dialog yet: cancel is a 409, not a crash.
    const idle = await api<{ detail: string }>(
      server.base,
      "/api/fs/pick-directory/cancel",
      "POST",
    );
    assert.equal(idle.status, 409);
    assert.equal(idle.body.detail, "no system folder dialog is open");

    const pending = api<{ cancelled: boolean }>(
      server.base,
      "/api/fs/pick-directory",
      "POST",
      {},
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls, 1);
    assert.ok(firstSignal !== undefined, "the pick route must pass an AbortSignal");

    const cancel = await api<{ cancelled: boolean }>(
      server.base,
      "/api/fs/pick-directory/cancel",
      "POST",
    );
    assert.equal(cancel.status, 200);
    assert.deepEqual(cancel.body, { cancelled: true });
    assert.equal(firstSignal?.aborted, true, "cancel aborts the in-flight pick");
    assert.equal(pickSettled, false, "the aborted pick must still be unwinding");

    // The cancel released the slot immediately: a second cancel during the
    // ~3 s settle window is already 409, not another 200.
    const duringUnwind = await api<{ detail: string }>(
      server.base,
      "/api/fs/pick-directory/cancel",
      "POST",
    );
    assert.equal(duringUnwind.status, 409);
    assert.equal(duringUnwind.body.detail, "no system folder dialog is open");
    assert.equal(pickSettled, false, "the asserted 409 happened before the pick settled");

    releaseUnwind();
    const picked = await pending;
    assert.equal(picked.status, 200);
    assert.deepEqual(picked.body, { cancelled: true });

    // The dialog is gone after the unwind too.
    const again = await api<{ detail: string }>(
      server.base,
      "/api/fs/pick-directory/cancel",
      "POST",
    );
    assert.equal(again.status, 409);
    assert.equal(again.body.detail, "no system folder dialog is open");

    const next = await api<{ path: string }>(
      server.base,
      "/api/fs/pick-directory",
      "POST",
      {},
    );
    assert.equal(next.status, 200);
    assert.deepEqual(next.body, { path: "C:\\after-cancel" });
  } finally {
    releaseUnwind();
    resolveAborted({ cancelled: true });
    await server.close();
  }
});

test("POST /api/fs/pick-directory: 501 unsupported", async () => {
  const server = await startServer(async () => {
    throw new PickDirectoryError("unsupported", "the system folder dialog is not available on this platform");
  });
  try {
    const res = await api<{ detail: string }>(server.base, "/api/fs/pick-directory", "POST", {});
    assert.equal(res.status, 501);
    assert.equal(res.body.detail, "the system folder dialog is not available on this platform");
  } finally {
    await server.close();
  }
});

test("POST /api/fs/pick-directory: 408 timeout", async () => {
  const server = await startServer(async () => {
    throw new PickDirectoryError("timeout", "the system folder dialog timed out");
  });
  try {
    const res = await api<{ detail: string }>(server.base, "/api/fs/pick-directory", "POST", {});
    assert.equal(res.status, 408);
    assert.equal(res.body.detail, "the system folder dialog timed out");
  } finally {
    await server.close();
  }
});

test("POST /api/fs/pick-directory: 500 failed with bounded message", async () => {
  const server = await startServer(async () => {
    throw new PickDirectoryError("failed", "picker exploded");
  });
  try {
    const res = await api<{ detail: string }>(server.base, "/api/fs/pick-directory", "POST", {});
    assert.equal(res.status, 500);
    assert.equal(res.body.detail, "picker exploded");
  } finally {
    await server.close();
  }
});

test("POST /api/fs/pick-directory: 400 malformed body/type", async () => {
  const server = await startServer(async () => ({ path: "C:\\nope" }));
  try {
    const malformed = await api<{ detail: string }>(
      server.base,
      "/api/fs/pick-directory",
      "POST",
      "{not-json",
    );
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.detail, "invalid request body");

    const nullBody = await api<{ detail: string }>(
      server.base,
      "/api/fs/pick-directory",
      "POST",
      "null",
    );
    assert.equal(nullBody.status, 400);
    assert.equal(nullBody.body.detail, "invalid request body");

    const wrongType = await api<{ detail: string }>(server.base, "/api/fs/pick-directory", "POST", {
      initial_path: 123,
    });
    assert.equal(wrongType.status, 400);
    assert.equal(wrongType.body.detail, "invalid request body");
  } finally {
    await server.close();
  }
});

test("POST /api/fs/pick-directory: 400 invalid_initial", async () => {
  const server = await startServer(async () => {
    throw new PickDirectoryError("invalid_initial", "initial path is not a directory");
  });
  try {
    const res = await api<{ detail: string }>(server.base, "/api/fs/pick-directory", "POST", {
      initial_path: "C:\\missing",
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.detail, "initial path is not a directory");
  } finally {
    await server.close();
  }
});
