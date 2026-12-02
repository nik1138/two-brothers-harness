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
import { PluginManager } from "../src/plugins.ts";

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

test("plugins scaffold creates a valid template and loads through PluginManager", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");
    const io = makeIO();
    const code = await main(
      ["plugins", "scaffold", "my_tool", "--plugins-dir", pluginsDir, "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out.join("\n")) as { path: string; kind: string; created: boolean };
    assert.equal(report.kind, "code");
    assert.equal(report.created, true);
    assert.equal(report.path, path.resolve(pluginsDir, "my_tool.mts"));
    assert.equal(fs.existsSync(report.path), true);
    const content = fs.readFileSync(report.path, "utf-8");
    assert.ok(content.includes("register(ctx)"));
    assert.ok(content.includes("add_tool"));
    assert.ok(content.includes("loaded only when selected"));

    const manager = await PluginManager.create(pluginsDir, ["my_tool"], { selectedOnly: true });
    assert.deepEqual(manager.errors, []);
    assert.equal(manager.plugins.has("my_tool"), true);
    const toolNames = manager.plugins.get("my_tool")?.tools.map((t) => t.name) ?? [];
    assert.ok(toolNames.length >= 1);
  });
});

test("plugins scaffold human output, name validation, refusal and force", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");
    const io = makeIO();
    const code = await main(["plugins", "scaffold", "good_name", "--plugins-dir", pluginsDir], io);
    assert.equal(code, 0, io.err.join("\n"));
    assert.equal(io.out.length, 1);
    assert.match(io.out[0], /^created plugin scaffold: /);
    assert.ok(io.out[0].includes(path.resolve(pluginsDir, "good_name.mts")));

    const bad = makeIO();
    const badCode = await main(["plugins", "scaffold", "Bad-Name", "--plugins-dir", pluginsDir, "--json"], bad);
    assert.equal(badCode, 2);
    assert.ok(bad.err.join("\n").includes("[error]"));
    assert.ok(bad.err.join("\n").includes("invalid plugin name"));

    const exists = makeIO();
    const existsCode = await main(["plugins", "scaffold", "good_name", "--plugins-dir", pluginsDir], exists);
    assert.equal(existsCode, 1);
    assert.ok(exists.err.join("\n").includes("already exists"));

    const forced = makeIO();
    const forcedCode = await main(
      ["plugins", "scaffold", "good_name", "--plugins-dir", pluginsDir, "--force", "--json"],
      forced,
    );
    assert.equal(forcedCode, 0, forced.err.join("\n"));
    const forcedReport = JSON.parse(forced.out.join("\n")) as { created: boolean; path: string };
    assert.equal(forcedReport.created, true);
    assert.equal(forcedReport.path, path.resolve(pluginsDir, "good_name.mts"));
  });
});

test("plugins install copies a single plugin file with human and json output", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");
    const source = path.join(dir, "src", "my_tool.mts");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(
      source,
      [
        "export function register(ctx) {",
        '  ctx.add_tool("echo", (args) => args, { description: "echo", parameters: { type: "object", properties: {} } });',
        "}",
        "",
      ].join("\n"),
      "utf-8",
    );

    const io = makeIO();
    const code = await main(
      ["plugins", "install", source, "--plugins-dir", pluginsDir, "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out.join("\n")) as { target: string; kind: string; copied: boolean };
    assert.equal(report.kind, "code");
    assert.equal(report.copied, true);
    assert.equal(report.target, path.resolve(pluginsDir, "my_tool.mts"));
    assert.equal(fs.existsSync(report.target), true);

    const io2 = makeIO();
    const code2 = await main(
      ["plugins", "install", source, "--plugins-dir", path.join(dir, "plugins2"), "--name", "renamed"],
      io2,
    );
    assert.equal(code2, 0, io2.err.join("\n"));
    assert.match(io2.out[0], /^installed plugin: /);
    assert.ok(fs.existsSync(path.join(dir, "plugins2", "renamed.mts")));
  });
});

test("plugins install copies a bundle, supports dry-run, and refuses collisions", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");
    const bundleSrc = path.join(dir, "bundle-src");
    fs.mkdirSync(path.join(bundleSrc, "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(bundleSrc, "plugin.json"),
      JSON.stringify({ name: "bundle_src", version: "1.0.0", commands: "./commands" }, null, 2),
      "utf-8",
    );
    fs.writeFileSync(path.join(bundleSrc, "commands", "hello.md"), "---\ndescription: hi\n---\nHello\n", "utf-8");

    const dry = makeIO();
    const dryCode = await main(
      ["plugins", "install", bundleSrc, "--plugins-dir", pluginsDir, "--name", "my_bundle", "--dry-run", "--json"],
      dry,
    );
    assert.equal(dryCode, 0, dry.err.join("\n"));
    const dryReport = JSON.parse(dry.out.join("\n")) as { target: string; kind: string; copied: boolean };
    assert.equal(dryReport.kind, "bundle");
    assert.equal(dryReport.copied, false);
    assert.equal(dryReport.target, path.resolve(pluginsDir, "my_bundle"));
    assert.equal(fs.existsSync(dryReport.target), false);

    const io = makeIO();
    const code = await main(
      ["plugins", "install", bundleSrc, "--plugins-dir", pluginsDir, "--name", "my_bundle", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out.join("\n")) as { target: string; kind: string; copied: boolean };
    assert.equal(report.kind, "bundle");
    assert.equal(report.copied, true);
    assert.equal(fs.existsSync(path.join(report.target, "plugin.json")), true);
    assert.equal(fs.existsSync(path.join(report.target, "commands", "hello.md")), true);

    const collision = makeIO();
    const collisionCode = await main(
      ["plugins", "install", bundleSrc, "--plugins-dir", pluginsDir, "--name", "my_bundle"],
      collision,
    );
    assert.equal(collisionCode, 1);
    assert.ok(collision.err.join("\n").includes("already exists"));

    const forced = makeIO();
    const forcedCode = await main(
      ["plugins", "install", bundleSrc, "--plugins-dir", pluginsDir, "--name", "my_bundle", "--force"],
      forced,
    );
    assert.equal(forcedCode, 0, forced.err.join("\n"));
    assert.match(forced.out[0], /^installed bundle: /);
  });
});

test("plugins install refuses unsafe, missing, unsupported, and invalid name inputs", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");

    const missing = makeIO();
    assert.equal(await main(["plugins", "install", path.join(dir, "nope.mts"), "--plugins-dir", pluginsDir], missing), 1);
    assert.ok(missing.err.join("\n").includes("[error]"));

    const unsupported = makeIO();
    const txt = path.join(dir, "note.txt");
    fs.writeFileSync(txt, "nope", "utf-8");
    assert.equal(await main(["plugins", "install", txt, "--plugins-dir", pluginsDir], unsupported), 2);
    assert.ok(unsupported.err.join("\n").includes("unsupported"));

    const badName = makeIO();
    const okSrc = path.join(dir, "ok.mts");
    fs.writeFileSync(okSrc, "export function register(){}\n", "utf-8");
    assert.equal(
      await main(["plugins", "install", okSrc, "--plugins-dir", pluginsDir, "--name", "Bad-Name"], badName),
      2,
    );
    assert.ok(badName.err.join("\n").includes("invalid plugin name"));

    const badBundle = path.join(dir, "bad_bundle");
    fs.mkdirSync(badBundle, { recursive: true });
    const missingManifest = makeIO();
    assert.equal(await main(["plugins", "install", badBundle, "--plugins-dir", pluginsDir], missingManifest), 1);
    assert.ok(missingManifest.err.join("\n").includes("plugin.json"));
  });
});

test("plugins install refuses symlinked source entries", async () => {
  await withTempDir(async (dir) => {
    const pluginsDir = path.join(dir, "plugins");
    const targetFile = path.join(dir, "real.mts");
    fs.writeFileSync(targetFile, "export function register(){}\n", "utf-8");
    const linkFile = path.join(dir, "link.mts");
    let symlinkOk = true;
    try {
      fs.symlinkSync(targetFile, linkFile);
    } catch {
      symlinkOk = false;
    }
    if (symlinkOk) {
      const io = makeIO();
      const code = await main(["plugins", "install", linkFile, "--plugins-dir", pluginsDir], io);
      assert.equal(code, 1);
      assert.ok(io.err.join("\n").includes("symlink"));
    }

    const bundleSrc = path.join(dir, "bundle-src");
    fs.mkdirSync(bundleSrc, { recursive: true });
    fs.writeFileSync(path.join(bundleSrc, "plugin.json"), JSON.stringify({ name: "bundle_src" }), "utf-8");
    const outside = path.join(dir, "outside.txt");
    fs.writeFileSync(outside, "secret", "utf-8");
    let bundleSymlinkOk = true;
    try {
      fs.symlinkSync(outside, path.join(bundleSrc, "leak.txt"));
    } catch {
      bundleSymlinkOk = false;
    }
    if (bundleSymlinkOk) {
      const io = makeIO();
      const code = await main(
        ["plugins", "install", bundleSrc, "--plugins-dir", pluginsDir, "--name", "bundle_src"],
        io,
      );
      assert.equal(code, 1);
      assert.ok(io.err.join("\n").includes("symlink"));
    }

    if (!symlinkOk && !bundleSymlinkOk) {
      // Symlink creation is not permitted in this environment; the refusal path
      // is exercised on platforms where symlinks can be created.
      assert.ok(true);
    }
  });
});
