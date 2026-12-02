/**
 * Plugin scaffold/install helpers for the `two-brothers plugins` CLI.
 *
 * Local developer convenience: create a minimal plugin template or copy an
 * existing plugin file/bundle into a plugins directory. No server changes, no
 * runtime dependencies beyond node:fs/path.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export const PLUGIN_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
const CODE_EXTENSIONS = new Set([".ts", ".mts", ".mjs"]);

export type PluginScaffoldErrorCode =
  | "invalid-name"
  | "exists"
  | "missing-source"
  | "unsafe"
  | "unsupported"
  | "io";

export class PluginScaffoldError extends Error {
  readonly code: PluginScaffoldErrorCode;

  constructor(code: PluginScaffoldErrorCode, message: string) {
    super(message);
    this.name = "PluginScaffoldError";
    this.code = code;
  }
}

/** Usage/validation errors exit 2; IO/refusals exit 1. */
export function scaffoldErrorExitCode(code: PluginScaffoldErrorCode): 1 | 2 {
  switch (code) {
    case "invalid-name":
    case "unsupported":
      return 2;
    case "exists":
    case "missing-source":
    case "unsafe":
    case "io":
      return 1;
  }
}

export interface ScaffoldPluginOptions {
  name: string;
  pluginsDir?: string;
  cwd?: string;
  force?: boolean;
}

export interface ScaffoldPluginResult {
  path: string;
  created: true;
}

export interface InstallPluginOptions {
  source: string;
  pluginsDir?: string;
  cwd?: string;
  name?: string;
  force?: boolean;
  dryRun?: boolean;
}

export interface InstallPluginResult {
  target: string;
  kind: "code" | "bundle";
  copied: boolean;
}

function resolvePluginsDir(pluginsDir: string | undefined, cwd: string): string {
  const base = cwd || process.cwd();
  if (pluginsDir === undefined || pluginsDir.trim() === "") {
    return path.resolve(base, "plugins");
  }
  return path.resolve(base, pluginsDir);
}

function assertValidPluginName(name: string): void {
  if (!PLUGIN_NAME_RE.test(name)) {
    throw new PluginScaffoldError(
      "invalid-name",
      `invalid plugin name ${JSON.stringify(name)}: expected ${PLUGIN_NAME_RE.source}`,
    );
  }
}

function isSymlink(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink();
  } catch (err) {
    throw wrapIo(err, `failed to inspect ${filePath}`);
  }
}

function wrapIo(err: unknown, fallback: string): PluginScaffoldError {
  if (err instanceof PluginScaffoldError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new PluginScaffoldError("io", `${fallback}: ${message}`);
}

function ensureDir(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw wrapIo(err, `failed to create directory ${dir}`);
  }
}

function refuseExisting(target: string, force: boolean | undefined): void {
  let exists = false;
  try {
    fs.lstatSync(target);
    exists = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw wrapIo(err, `failed to inspect ${target}`);
  }
  if (exists && !force) {
    throw new PluginScaffoldError(
      "exists",
      `destination already exists: ${target} (use --force to overwrite)`,
    );
  }
}

export function renderPluginTemplate(name: string): string {
  return `/**
 * ${name} plugin scaffold.
 *
 * Exports register(ctx) for the plugin loader. This file is loaded only when selected
 * (for example in Settings or via CLI/TUI plugin selection). Placing it in
 * plugins/ does not load it by itself.
 */
export function register(ctx: any): void {
  ctx.add_tool(
    "example_hello",
    (args: { name?: string }) => {
      const who = typeof args.name === "string" && args.name.length > 0 ? args.name : "world";
      return { message: \`Hello from ${name}, \${who}!\` };
    },
    {
      description: "Example tool from the ${name} plugin scaffold. Replace it.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Name to greet" },
        },
        required: [],
        additionalProperties: false,
      },
      scope: "shared",
    },
  );
}
`;
}

export function scaffoldPlugin(options: ScaffoldPluginOptions): ScaffoldPluginResult {
  const cwd = options.cwd ?? process.cwd();
  const name = options.name;
  assertValidPluginName(name);
  const pluginsDir = resolvePluginsDir(options.pluginsDir, cwd);
  const target = path.join(pluginsDir, `${name}.mts`);
  refuseExisting(target, options.force);
  ensureDir(pluginsDir);
  const content = renderPluginTemplate(name);
  try {
    fs.writeFileSync(target, content, "utf-8");
  } catch (err) {
    throw wrapIo(err, `failed to write ${target}`);
  }
  return { path: path.resolve(target), created: true };
}

function resolveSource(source: string, cwd: string): string {
  if (source.trim() === "") {
    throw new PluginScaffoldError("missing-source", "missing source path");
  }
  return path.resolve(cwd, source);
}

function lstatOrMissing(filePath: string): fs.Stats | null {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw wrapIo(err, `failed to inspect ${filePath}`);
  }
}

function ensureNoSymlinkEntries(root: string): void {
  const stat = lstatOrMissing(root);
  if (stat === null) {
    throw new PluginScaffoldError("missing-source", `source not found: ${root}`);
  }
  if (stat.isSymbolicLink()) {
    throw new PluginScaffoldError("unsafe", `symlinked source entry refused: ${root}`);
  }
  if (stat.isDirectory()) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch (err) {
      throw wrapIo(err, `failed to read directory ${root}`);
    }
    for (const entry of entries) {
      ensureNoSymlinkEntries(path.join(root, entry.name));
    }
    return;
  }
  if (!stat.isFile()) {
    throw new PluginScaffoldError("unsafe", `unsupported source entry type: ${root}`);
  }
}

function copyBundleTree(sourceDir: string, targetDir: string): void {
  ensureDir(targetDir);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  } catch (err) {
    throw wrapIo(err, `failed to read directory ${sourceDir}`);
  }
  for (const entry of entries) {
    const src = path.join(sourceDir, entry.name);
    const dst = path.join(targetDir, entry.name);
    const stat = lstatOrMissing(src);
    if (stat === null) {
      throw new PluginScaffoldError("missing-source", `source not found: ${src}`);
    }
    if (stat.isSymbolicLink()) {
      throw new PluginScaffoldError("unsafe", `symlinked source entry refused: ${src}`);
    }
    if (stat.isDirectory()) {
      copyBundleTree(src, dst);
    } else if (stat.isFile()) {
      try {
        fs.copyFileSync(src, dst);
      } catch (err) {
        throw wrapIo(err, `failed to copy ${src} to ${dst}`);
      }
    } else {
      throw new PluginScaffoldError("unsafe", `unsupported source entry type: ${src}`);
    }
  }
}

function removeExistingTarget(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err) {
    throw wrapIo(err, `failed to remove ${target}`);
  }
}

export function installPlugin(options: InstallPluginOptions): InstallPluginResult {
  const cwd = options.cwd ?? process.cwd();
  const pluginsDir = resolvePluginsDir(options.pluginsDir, cwd);
  const sourcePath = resolveSource(options.source, cwd);
  const sourceStat = lstatOrMissing(sourcePath);
  if (sourceStat === null) {
    throw new PluginScaffoldError("missing-source", `source not found: ${sourcePath}`);
  }
  if (sourceStat.isSymbolicLink()) {
    throw new PluginScaffoldError("unsafe", `symlinked source refused: ${sourcePath}`);
  }

  if (sourceStat.isFile()) {
    const ext = path.extname(sourcePath).toLowerCase();
    if (!CODE_EXTENSIONS.has(ext)) {
      throw new PluginScaffoldError(
        "unsupported",
        `unsupported plugin source extension ${JSON.stringify(ext || path.basename(sourcePath))}: expected .ts, .mts, or .mjs`,
      );
    }
    const name = options.name ?? path.basename(sourcePath, ext);
    assertValidPluginName(name);
    const target = path.resolve(pluginsDir, `${name}${ext}`);
    refuseExisting(target, options.force);
    if (options.dryRun) {
      return { target, kind: "code", copied: false };
    }
    ensureDir(pluginsDir);
    if (options.force) removeExistingTarget(target);
    try {
      fs.copyFileSync(sourcePath, target);
    } catch (err) {
      throw wrapIo(err, `failed to copy ${sourcePath} to ${target}`);
    }
    return { target, kind: "code", copied: true };
  }

  if (sourceStat.isDirectory()) {
    const name = options.name ?? path.basename(sourcePath);
    assertValidPluginName(name);
    const manifestPath = path.join(sourcePath, "plugin.json");
    const manifestStat = lstatOrMissing(manifestPath);
    if (manifestStat === null) {
      throw new PluginScaffoldError(
        "missing-source",
        `bundle source missing plugin.json: ${manifestPath}`,
      );
    }
    if (manifestStat.isSymbolicLink()) {
      throw new PluginScaffoldError("unsafe", `symlinked source entry refused: ${manifestPath}`);
    }
    if (!manifestStat.isFile()) {
      throw new PluginScaffoldError("unsafe", `bundle plugin.json is not a file: ${manifestPath}`);
    }
    try {
      fs.accessSync(manifestPath, fs.constants.R_OK);
    } catch (err) {
      throw wrapIo(err, `bundle plugin.json is not readable: ${manifestPath}`);
    }
    // Validate manifest is readable JSON? "require a readable plugin.json" - readable is enough; copying is the main job.
    // But better be robust and not copy garbage blindly? Spec says "require a readable plugin.json" - I'll ensure it's readable.
    ensureNoSymlinkEntries(sourcePath);

    const target = path.resolve(pluginsDir, name);
    refuseExisting(target, options.force);
    if (options.dryRun) {
      return { target, kind: "bundle", copied: false };
    }
    ensureDir(pluginsDir);
    if (options.force) removeExistingTarget(target);
    copyBundleTree(sourcePath, target);
    return { target, kind: "bundle", copied: true };
  }

  throw new PluginScaffoldError("unsupported", `unsupported source type: ${sourcePath}`);
}
