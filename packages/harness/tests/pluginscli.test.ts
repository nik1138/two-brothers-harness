/**
 * `plugins list` / `plugins check` CLI lane: read-only plugin inspection
 * without a run or the web UI. Hermetic: temp plugin dirs, temp sessions dirs,
 * in-process `main(argv, io)`, no server, no network.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-plugins-cli-"));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writePlugin(root: string, name: string, content: string): string {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf-8");
  return file;
}

function writeSettings(sessionsDir: string, settings: unknown): void {
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.writeFileSync(path.join(sessionsDir, "settings.json"), JSON.stringify(settings, null, 2), "utf-8");
}

const GOOD_PLUGIN = [
  "export const configSchema = {",
  "  type: 'object',",
  "  properties: { maxChars: { type: 'integer', minimum: 1 } },",
  "  additionalProperties: false,",
  "};",
  "export function register(ctx) {",
  '  ctx.set_description("A good test plugin");',
  '  ctx.add_tool("shared_tool", () => "s", { description: "a shared tool", scope: "shared" });',
  '  ctx.add_tool("junior_tool", () => "j", { description: "a junior tool", scope: "junior" });',
  "}",
  "",
].join("\n");

const BROKEN_PLUGIN = "throw new Error('broken at import');\n";

function unselectedPlugin(markerFile: string): string {
  return [
    "import * as fs from 'node:fs';",
    `fs.writeFileSync(${JSON.stringify(markerFile)}, 'loaded', 'utf-8');`,
    "export function register(ctx) {",
    '  ctx.set_description("Should not load by default");',
    "}",
    "",
  ].join("\n");
}

function makeBundle(pluginsDir: string, name: string): void {
  const dir = path.join(pluginsDir, name);
  fs.mkdirSync(path.join(dir, "commands"), { recursive: true });
  fs.mkdirSync(path.join(dir, "skills", "demo"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify(
      {
        name,
        description: "Bundle plugin",
        version: "1.2.3",
        commands: "./commands",
        skills: "./skills",
      },
      null,
      2,
    ),
    "utf-8",
  );
  fs.writeFileSync(path.join(dir, "commands", "hello.md"), "---\ndescription: hi\n---\nHello\n", "utf-8");
  fs.writeFileSync(
    path.join(dir, "skills", "demo", "SKILL.md"),
    "---\ndescription: demo skill\n---\nBody\n",
    "utf-8",
  );
}

async function setupFixture(dir: string): Promise<{ pluginsDir: string; sessionsDir: string; marker: string }> {
  const pluginsDir = path.join(dir, "plugins");
  const sessionsDir = path.join(dir, "sessions");
  const marker = path.join(dir, "unselected.marker");
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.writeFileSync(path.join(pluginsDir, "package.json"), JSON.stringify({ type: "module" }), "utf-8");
  writePlugin(pluginsDir, "good.ts", GOOD_PLUGIN);
  writePlugin(pluginsDir, "broken.ts", BROKEN_PLUGIN);
  writePlugin(pluginsDir, "unselected.ts", unselectedPlugin(marker));
  makeBundle(pluginsDir, "bundle");
  writeSettings(sessionsDir, {
    version: 1,
    plugins: [{ path: "good", options: { maxChars: 5 } }, "broken", "ghost"],
  });
  return { pluginsDir, sessionsDir, marker };
}

test("plugins list --json reports shape, selection, errors, missing, unselected and never imports unselected by default", async () => {
  await withTempDir(async (dir) => {
    const { pluginsDir, sessionsDir, marker } = await setupFixture(dir);
    const io = makeIO();
    const code = await main(
      ["plugins", "list", "--plugins-dir", pluginsDir, "--sessions-dir", sessionsDir, "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    assert.deepEqual(io.err, []);
    assert.equal(io.out.length, 1);
    const report = JSON.parse(io.out[0]) as Record<string, any>;
    assert.equal(report.directory, path.resolve(pluginsDir));
    assert.equal(report.settingsFile, path.resolve(path.join(sessionsDir, "settings.json")));
    assert.deepEqual(report.selected, ["good", "broken", "ghost"]);
    assert.deepEqual(report.missing, ["ghost"]);
    assert.equal(report.ok, false);

    const good = report.code.find((entry: any) => entry.name === "good");
    assert.ok(good, "good plugin reported");
    assert.equal(good.enabled, true);
    assert.equal(good.description, "A good test plugin");
    assert.equal(good.file, path.resolve(path.join(pluginsDir, "good.ts")));
    assert.deepEqual(good.toolsByScope, { shared: ["shared_tool"], senior: [], junior: ["junior_tool"] });
    assert.deepEqual(good.options, { maxChars: 5 });

    const brokenError = report.errors.find((entry: any) => entry.plugin === "broken");
    assert.ok(brokenError, "broken plugin reported as error");
    assert.equal(typeof brokenError.error, "string");
    assert.ok(brokenError.error.length > 0);

    const unselected = report.unselected.find((entry: any) => entry.name === "unselected");
    assert.ok(unselected, "unselected plugin listed");
    assert.equal(unselected.file, path.resolve(path.join(pluginsDir, "unselected.ts")));

    const bundle = report.bundles.find((entry: any) => entry.name === "bundle");
    assert.ok(bundle, "bundle reported");
    assert.equal(bundle.description, "Bundle plugin");
    assert.equal(bundle.version, "1.2.3");
    assert.equal(bundle.commands, true);
    assert.equal(bundle.skills, true);

    assert.equal(fs.existsSync(marker), false, "unselected plugin must not be imported by default");
  });
});

test("plugins list human output contains directory, names and missing", async () => {
  await withTempDir(async (dir) => {
    const { pluginsDir, sessionsDir } = await setupFixture(dir);
    const io = makeIO();
    const code = await main(["plugins", "list", "--plugins-dir", pluginsDir, "--sessions-dir", sessionsDir], io);
    assert.equal(code, 0, io.err.join("\n"));
    const text = io.out.join("\n");
    assert.match(text, /plugins directory:/);
    assert.match(text, /good/);
    assert.match(text, /bundle/);
    assert.match(text, /missing/i);
    assert.match(text, /ghost/);
  });
});

test("plugins check exits 1 with broken selected and ghost; JSON ok:false", async () => {
  await withTempDir(async (dir) => {
    const { pluginsDir, sessionsDir } = await setupFixture(dir);
    const io = makeIO();
    const code = await main(
      ["plugins", "check", "--plugins-dir", pluginsDir, "--sessions-dir", sessionsDir, "--json"],
      io,
    );
    assert.equal(code, 1, io.out.join("\n"));
    const report = JSON.parse(io.out[0]) as Record<string, any>;
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((entry: any) => entry.plugin === "broken"));
    assert.deepEqual(report.missing, ["ghost"]);
  });
});

test("plugins check exits 0 and ok:true for a clean selection", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, "package.json"), JSON.stringify({ type: "module" }), "utf-8");
    writePlugin(pluginsDir, "good.ts", GOOD_PLUGIN);
    writeSettings(sessionsDir, { version: 1, plugins: [{ path: "good", options: { maxChars: 2 } }] });
    const io = makeIO();
    const code = await main(
      ["plugins", "check", "--plugins-dir", pluginsDir, "--sessions-dir", sessionsDir, "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out[0]) as Record<string, any>;
    assert.equal(report.ok, true);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.missing, []);
  });
});

test("plugins check --all imports every discovered code plugin and reports marker", async () => {
  await withTempDir(async (dir) => {
    const { pluginsDir, sessionsDir, marker } = await setupFixture(dir);
    assert.equal(fs.existsSync(marker), false);
    const io = makeIO();
    const code = await main(
      ["plugins", "check", "--all", "--plugins-dir", pluginsDir, "--sessions-dir", sessionsDir, "--json"],
      io,
    );
    assert.equal(code, 1, io.out.join("\n"));
    const report = JSON.parse(io.out[0]) as Record<string, any>;
    assert.equal(fs.existsSync(marker), true, "unselected plugin should be imported with --all");
    const names = report.code.map((entry: any) => entry.name);
    assert.ok(names.includes("unselected"), names.join(", "));
    assert.ok(report.errors.some((entry: any) => entry.plugin === "broken"));
  });
});

test("plugins --help exits 0 and mentions plugins list/check/--all", async () => {
  const io = makeIO();
  const code = await main(["plugins", "--help"], io);
  assert.equal(code, 0, io.err.join("\n"));
  const text = io.out.join("\n");
  assert.match(text, /plugins list/);
  assert.match(text, /plugins check/);
  assert.match(text, /--all/);
});

test("plugins check --json reports ok:false and exits 1 on clean-ish? no, exits 1 on errors/missing", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, "package.json"), JSON.stringify({ type: "module" }), "utf-8");
    writePlugin(pluginsDir, "broken.ts", BROKEN_PLUGIN);
    writeSettings(sessionsDir, { version: 1, plugins: ["broken"] });
    const io = makeIO();
    const code = await main(
      ["plugins", "check", "--plugins-dir", pluginsDir, "--sessions-dir", sessionsDir, "--json"],
      io,
    );
    assert.equal(code, 1);
    const report = JSON.parse(io.out[0]) as Record<string, any>;
    assert.equal(report.ok, false);
  });
});

test("plugins flag/env resolution: --plugins-dir wins and env is honored", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "custom-plugins");
    const envPluginsDir = path.join(dir, "env-plugins");
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(envPluginsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, "package.json"), JSON.stringify({ type: "module" }), "utf-8");
    fs.writeFileSync(path.join(envPluginsDir, "package.json"), JSON.stringify({ type: "module" }), "utf-8");
    writePlugin(pluginsDir, "good.ts", GOOD_PLUGIN);
    writePlugin(envPluginsDir, "good.ts", "throw new Error('env dir should not be used');\n");
    writeSettings(sessionsDir, { version: 1, plugins: ["good"] });

    const io = makeIO();
    const code = await main(
      ["plugins", "list", "--plugins-dir", pluginsDir, "--sessions-dir", sessionsDir, "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out[0]) as Record<string, any>;
    assert.equal(report.directory, path.resolve(pluginsDir));
    assert.ok(report.code.some((entry: any) => entry.name === "good"));

    const prev = process.env.TWO_BROTHERS_PLUGINS_DIR;
    process.env.TWO_BROTHERS_PLUGINS_DIR = pluginsDir;
    try {
      const envIo = makeIO();
      const envCode = await main(
        ["plugins", "list", "--sessions-dir", sessionsDir, "--json"],
        envIo,
      );
      assert.equal(envCode, 0, envIo.err.join("\n"));
      const envReport = JSON.parse(envIo.out[0]) as Record<string, any>;
      assert.equal(envReport.directory, path.resolve(pluginsDir));
    } finally {
      if (prev === undefined) delete process.env.TWO_BROTHERS_PLUGINS_DIR;
      else process.env.TWO_BROTHERS_PLUGINS_DIR = prev;
    }
  });
});

test("plugins list/check default never imports unselected plugin even when it throws at import", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");
    const sessionsDir = path.join(dir, "sessions");
    const marker = path.join(dir, "marker.txt");
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, "package.json"), JSON.stringify({ type: "module" }), "utf-8");
    writePlugin(pluginsDir, "good.ts", GOOD_PLUGIN);
    writePlugin(pluginsDir, "bad_unselected.ts", [
      "import * as fs from 'node:fs';",
      `fs.writeFileSync(${JSON.stringify(marker)}, 'x', 'utf-8');`,
      "throw new Error('should not run');",
      "",
    ].join("\n"));
    writeSettings(sessionsDir, { version: 1, plugins: ["good"] });

    for (const sub of ["list", "check"] as const) {
      if (fs.existsSync(marker)) fs.rmSync(marker);
      const io = makeIO();
      const code = await main(
        ["plugins", sub, "--plugins-dir", pluginsDir, "--sessions-dir", sessionsDir, "--json"],
        io,
      );
      assert.equal(code, 0, `${sub}: ${io.err.join("\n")}\n${io.out.join("\n")}`);
      const report = JSON.parse(io.out[0]) as Record<string, any>;
      assert.equal(fs.existsSync(marker), false, `${sub} should not import unselected plugin`);
      assert.ok(report.unselected.some((entry: any) => entry.name === "bad_unselected"));
      assert.equal(report.errors.some((entry: any) => entry.plugin === "bad_unselected"), false);
    }
  });
});

test("plugins requires explicit subcommand and rejects unknown subcommand", async () => {
  const io1 = makeIO();
  assert.equal(await main(["plugins"], io1), 2);
  assert.ok(io1.err.join("\n").includes("no subcommand"));

  const io2 = makeIO();
  assert.equal(await main(["plugins", "nope"], io2), 2);
  assert.ok(io2.err.join("\n").includes("unexpected argument"));
});
