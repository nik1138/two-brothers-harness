/**
 * Read-only diagnostics bundle: `two-brothers support`.
 *
 * Collects a shareable JSON report without mutating the store, acquiring the
 * writer lock, or contacting provider endpoints. The bundle is curated: it
 * never includes API keys, tokens, secrets, passwords, encrypted blobs,
 * session payloads, task text, prompt text, or tool output.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { defaultSessionsDir } from "./datadir.ts";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

import { DEFAULTS, type Config } from "./config.ts";
import {
  runDoctor,
  scanSessionStorage,
  type DoctorCheck,
  type SessionStorageSummary,
} from "./doctor.ts";
import { SessionLayout } from "./sessionlayout.ts";
import { resolveCliStyle, type CliStyle, plainCliStyle } from "./clistyle.ts";

export interface SupportBundleOptions {
  cwd?: string;
  sessionsDir?: string;
  out?: string;
  force?: boolean;
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Injectable config for doctor local checks (defaults to mock config). */
  config?: Config;
  /** Injectable clock for deterministic tests. */
  now?: () => Date;
  /** Injectable package version for deterministic tests. */
  packageVersion?: string;
  /**
   * Process-liveness probe for the sessions-store writer lock. Defaults to
   * `process.kill(pid, 0)`: EPERM = alive, ESRCH = dead, any other error or
   * throw = unknown. Injectable for hermetic tests; never mutates the lock.
   */
  isProcessAlive?: (pid: number) => boolean | "unknown";
}

export interface SupportBundleResult {
  path: string;
  bytes: number;
}

interface CuratedRoleSettings {
  provider?: string;
  model?: string;
  kind?: string;
  provider_ref?: string;
  effort?: string;
  base_url_configured: boolean;
  api_key_configured: boolean;
}

interface CuratedProviderSettings {
  name: string;
  kind?: string;
  models: string[];
  base_url_configured: boolean;
  api_key_configured: boolean;
  context_window?: number;
  catalog_id?: string;
}

interface CuratedSettingsSummary {
  present: boolean;
  readable: boolean;
  parse_error?: string;
  provider?: string;
  base_url_configured?: boolean;
  api_key_configured?: boolean;
  roles?: {
    senior?: CuratedRoleSettings;
    junior?: CuratedRoleSettings;
  };
  subagent?: {
    provider?: string;
    model?: string;
    kind?: string;
    provider_ref?: string;
    effort?: string;
    base_url_configured: boolean;
    api_key_configured: boolean;
  };
  providers?: CuratedProviderSettings[];
  approval_policy?: string;
  compaction?: Record<string, number>;
  plugins_configured?: number;
}

export interface SupportBundle {
  generated_at: string;
  package: { name: string; version: string };
  runtime: { node: string; platform: string; arch: string };
  sessions_dir: string;
  layout: {
    mode: "flat" | "dirs";
    sessions_dir_exists: boolean;
  };
  writer_lock: {
    locked: boolean;
    /** Liveness classification, additive. "none" when no lock is present. */
    state: "none" | "live" | "stale" | "unknown";
    owner?: string;
    pid?: number;
    created?: string;
  };
  doctor_local: {
    ok: boolean;
    checks: DoctorCheck[];
  };
  storage: SessionStorageSummary | { missing: true };
  settings: CuratedSettingsSummary;
  env: {
    two_brothers_names: string[];
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const s = asNonEmptyString(item);
    if (s) out.push(s);
  }
  return out;
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function hasConfiguredSecret(value: unknown): boolean {
  return asNonEmptyString(value) !== undefined;
}

function readPackageVersion(): string {
  try {
    const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    const raw = fs.readFileSync(pkgPath, "utf-8");
    const parsed = JSON.parse(raw) as { version?: unknown; name?: unknown };
    return typeof parsed.version === "string" && parsed.version ? parsed.version : "unknown";
  } catch {
    return "unknown";
  }
}

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number, width = 2): string => String(n).padStart(width, "0");
  return (
    pad(date.getUTCFullYear(), 4) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    "-" +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds())
  );
}

function defaultSupportFileName(date: Date): string {
  return `two-brothers-support-${formatUtcTimestamp(date)}.json`;
}

function reserveDefaultOutputPath(cwd: string, date: Date): string {
  const base = formatUtcTimestamp(date);
  for (let i = 0; i < 10_000; i += 1) {
    const name = i === 0
      ? `two-brothers-support-${base}.json`
      : `two-brothers-support-${base}-${i}.json`;
    const candidate = path.resolve(cwd, name);
    try {
      const fd = fs.openSync(candidate, "wx");
      fs.closeSync(fd);
      return candidate;
    } catch (exc) {
      const code = (exc as NodeJS.ErrnoException | null | undefined)?.code;
      if (code === "EEXIST") continue;
      throw exc;
    }
  }
  throw new Error("could not allocate a default support bundle filename");
}

function resolveOutputPath(cwd: string, out: string | undefined, date: Date, force: boolean): { path: string; reserved: boolean } {
  if (out !== undefined) {
    const trimmed = out.trim();
    if (!trimmed) throw new Error("invalid --out: empty path");
    const resolved = path.resolve(cwd, trimmed);
    if (fs.existsSync(resolved) && !force) {
      throw new Error(`output already exists: ${resolved} (use --force to overwrite)`);
    }
    return { path: resolved, reserved: false };
  }
  return { path: reserveDefaultOutputPath(cwd, date), reserved: true };
}

function atomicWriteJson(targetPath: string, value: unknown, replaceExisting: boolean): number {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(value, null, 2) + "\n";
  const bytes = Buffer.byteLength(payload, "utf-8");
  const tmp = path.join(dir, `.tmp-support-${process.pid}-${randomBytes(6).toString("hex")}.json`);
  try {
    fs.writeFileSync(tmp, payload, "utf-8");
    try {
      fs.renameSync(tmp, targetPath);
    } catch (exc) {
      const code = (exc as NodeJS.ErrnoException | null | undefined)?.code;
      if (replaceExisting && (code === "EEXIST" || code === "EPERM" || code === "EACCES")) {
        fs.rmSync(targetPath, { force: true });
        fs.renameSync(tmp, targetPath);
      } else {
        throw exc;
      }
    }
  } catch (exc) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw exc;
  }
  return bytes;
}

function curateRole(role: unknown): CuratedRoleSettings | undefined {
  const obj = asRecord(role);
  if (!obj) return undefined;
  const model = asNonEmptyString(obj.model);
  const provider = asNonEmptyString(obj.provider);
  const kind = asNonEmptyString(obj.kind);
  const providerRef = asNonEmptyString(obj.provider_ref);
  const effort = asNonEmptyString(obj.effort);
  return {
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(kind ? { kind } : {}),
    ...(providerRef ? { provider_ref: providerRef } : {}),
    ...(effort ? { effort } : {}),
    base_url_configured: hasConfiguredSecret(obj.base_url),
    api_key_configured: hasConfiguredSecret(obj.api_key),
  };
}

function curateSubagent(subagent: unknown): CuratedSettingsSummary["subagent"] | undefined {
  const obj = asRecord(subagent);
  if (!obj) return undefined;
  const model = asNonEmptyString(obj.model);
  const provider = asNonEmptyString(obj.provider);
  const kind = asNonEmptyString(obj.kind);
  const providerRef = asNonEmptyString(obj.provider_ref);
  const effort = asNonEmptyString(obj.effort);
  return {
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(kind ? { kind } : {}),
    ...(providerRef ? { provider_ref: providerRef } : {}),
    ...(effort ? { effort } : {}),
    base_url_configured: hasConfiguredSecret(obj.base_url),
    api_key_configured: hasConfiguredSecret(obj.api_key),
  };
}

function curateProviders(raw: unknown): CuratedProviderSettings[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const providers: CuratedProviderSettings[] = [];
  for (const item of raw) {
    const obj = asRecord(item);
    if (!obj) continue;
    const name = asNonEmptyString(obj.name);
    if (!name) continue;
    const kind = asNonEmptyString(obj.kind);
    const contextWindow = asPositiveInt(obj.context_window);
    const catalogId = asNonEmptyString(obj.catalog_id);
    providers.push({
      name,
      ...(kind ? { kind } : {}),
      models: asStringList(obj.models),
      base_url_configured: hasConfiguredSecret(obj.base_url),
      api_key_configured: hasConfiguredSecret(obj.api_key),
      ...(contextWindow ? { context_window: contextWindow } : {}),
      ...(catalogId ? { catalog_id: catalogId } : {}),
    });
  }
  return providers;
}

function curateCompaction(raw: unknown): Record<string, number> | undefined {
  const obj = asRecord(raw);
  if (!obj) return undefined;
  const keys = [
    "threshold_chars",
    "threshold_tokens",
    "reserve_chars",
    "reserve_tokens",
    "keep_recent_chars",
    "keep_recent_tokens",
  ];
  const out: Record<string, number> = {};
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function curatePlugins(raw: unknown): number | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.length;
}

function readCuratedSettings(settingsPath: string): CuratedSettingsSummary {
  let text: string;
  try {
    text = fs.readFileSync(settingsPath, "utf-8");
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException | null | undefined)?.code;
    if (code === "ENOENT") return { present: false, readable: true };
    return { present: true, readable: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { present: true, readable: true, parse_error: "invalid json" };
  }
  const obj = asRecord(parsed);
  if (!obj) return { present: true, readable: true, parse_error: "not an object" };

  const roles = asRecord(obj.roles);
  const senior = roles ? curateRole(roles.senior) : undefined;
  const junior = roles ? curateRole(roles.junior) : undefined;
  const subagent = curateSubagent(obj.subagent);
  const providers = curateProviders(obj.providers);
  const provider = asNonEmptyString(obj.provider);
  const baseUrlConfigured = hasConfiguredSecret(obj.base_url);
  const apiKeyConfigured = hasConfiguredSecret(obj.api_key);
  const approvalPolicy = asNonEmptyString(obj.approval_policy);
  const compaction = curateCompaction(obj.compaction);
  const pluginsConfigured = curatePlugins(obj.plugins);

  return {
    present: true,
    readable: true,
    ...(provider ? { provider } : {}),
    ...(baseUrlConfigured ? { base_url_configured: true } : {}),
    ...(apiKeyConfigured ? { api_key_configured: true } : {}),
    ...((senior || junior) ? { roles: { ...(senior ? { senior } : {}), ...(junior ? { junior } : {}) } } : {}),
    ...(subagent ? { subagent } : {}),
    ...(providers ? { providers } : {}),
    ...(approvalPolicy ? { approval_policy: approvalPolicy } : {}),
    ...(compaction ? { compaction } : {}),
    ...(pluginsConfigured !== undefined ? { plugins_configured: pluginsConfigured } : {}),
  };
}

function collectTwoBrothersEnvNames(env: NodeJS.ProcessEnv): string[] {
  return Object.keys(env)
    .filter((name) => name.startsWith("TWO_BROTHERS_"))
    .sort();
}

function defaultIsProcessAlive(pid: number): boolean | "unknown" {
  try {
    process.kill(pid, 0);
    return true;
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException | null | undefined)?.code;
    if (code === "EPERM") return true;
    if (code === "ESRCH") return false;
    return "unknown";
  }
}

function doctorConfigFromRawSettings(settingsPath: string): Config {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
  } catch {
    return { ...DEFAULTS, seniorSystem: "", juniorSystem: "", provider: "mock" };
  }
  const obj = asRecord(parsed);
  if (!obj) return { ...DEFAULTS, seniorSystem: "", juniorSystem: "", provider: "mock" };
  const roles = asRecord(obj.roles);
  const senior = roles ? asRecord(roles.senior) : null;
  const junior = roles ? asRecord(roles.junior) : null;

  const provider = asNonEmptyString(obj.provider) ?? asNonEmptyString(senior?.provider) ?? asNonEmptyString(junior?.provider) ?? "mock";
  const kind = asNonEmptyString(obj.kind) ?? "openai-compatible";
  const seniorKind = asNonEmptyString(senior?.kind) ?? kind;
  const juniorKind = asNonEmptyString(junior?.kind) ?? kind;

  const hasSharedBase = hasConfiguredSecret(obj.base_url);
  const hasSharedKey = hasConfiguredSecret(obj.api_key);
  const hasSeniorBase = hasConfiguredSecret(senior?.base_url);
  const hasSeniorKey = hasConfiguredSecret(senior?.api_key);
  const hasJuniorBase = hasConfiguredSecret(junior?.base_url);
  const hasJuniorKey = hasConfiguredSecret(junior?.api_key);

  return {
    ...DEFAULTS,
    seniorSystem: "",
    juniorSystem: "",
    provider,
    kind,
    seniorKind,
    juniorKind,
    seniorModel: asNonEmptyString(senior?.model) ?? "",
    juniorModel: asNonEmptyString(junior?.model) ?? "",
    baseUrl: hasSharedBase ? "https://configured.invalid" : "",
    apiKey: hasSharedKey ? "configured" : "",
    seniorBaseUrl: hasSeniorBase ? "https://senior.invalid" : "",
    seniorApiKey: hasSeniorKey ? "configured" : "",
    juniorBaseUrl: hasJuniorBase ? "https://junior.invalid" : "",
    juniorApiKey: hasJuniorKey ? "configured" : "",
  };
}

export async function buildSupportBundle(options: SupportBundleOptions = {}): Promise<SupportBundle> {
  const cwd = path.resolve(asNonEmptyString(options.cwd) ?? process.cwd());
  const sessionsDirRaw =
    asNonEmptyString(options.sessionsDir) ?? defaultSessionsDir(cwd);
  const sessionsDir = path.resolve(cwd, sessionsDirRaw);
  const env = options.env ?? process.env;
  const home = asNonEmptyString(options.home) ?? (process.env.HOME || process.env.USERPROFILE || "");
  const now = options.now ? options.now() : new Date();
  const pkgVersion = options.packageVersion ?? readPackageVersion();

  const layout = new SessionLayout(sessionsDir);
  let sessionsDirExists = false;
  try {
    sessionsDirExists = fs.statSync(sessionsDir).isDirectory();
  } catch {
    sessionsDirExists = false;
  }

  const isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
  let writerLockState: SupportBundle["writer_lock"] = { locked: false, state: "none" };
  try {
    const holder = layout.writerLock();
    if (holder) {
      let alive: boolean | "unknown" = "unknown";
      if (typeof holder.pid === "number") {
        try {
          alive = isProcessAlive(holder.pid);
        } catch {
          alive = "unknown";
        }
      }
      writerLockState = {
        locked: true,
        state: alive === true ? "live" : alive === false ? "stale" : "unknown",
        ...(holder.owner ? { owner: holder.owner } : {}),
        ...(typeof holder.pid === "number" ? { pid: holder.pid } : {}),
        ...(holder.created ? { created: holder.created } : {}),
      };
    }
  } catch {
    writerLockState = { locked: false, state: "none" };
  }

  const doctorReport = await runDoctor({
    config: options.config ?? doctorConfigFromRawSettings(path.join(sessionsDir, "settings.json")),
    cwd,
    sessionsDir,
    env,
    home,
    localOnly: true,
  });

  const storage = scanSessionStorage(sessionsDir) ?? { missing: true as const };
  const settings = readCuratedSettings(path.join(sessionsDir, "settings.json"));

  return {
    generated_at: now.toISOString(),
    package: { name: "@two-brothers/harness", version: pkgVersion },
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    sessions_dir: sessionsDir,
    layout: { mode: layout.mode(), sessions_dir_exists: sessionsDirExists },
    writer_lock: writerLockState,
    doctor_local: { ok: doctorReport.ok, checks: doctorReport.checks },
    storage,
    settings,
    env: { two_brothers_names: collectTwoBrothersEnvNames(env) },
  };
}

export async function writeSupportBundle(options: SupportBundleOptions = {}): Promise<SupportBundleResult> {
  const cwd = path.resolve(asNonEmptyString(options.cwd) ?? process.cwd());
  const now = options.now ? options.now() : new Date();
  const force = options.force === true;
  const target = resolveOutputPath(cwd, options.out, now, force);
  try {
    const bundle = await buildSupportBundle({ ...options, cwd, now: () => now });
    // Re-check overwrite for --out before write (defensive; resolveOutputPath already checked).
    if (options.out !== undefined && fs.existsSync(target.path) && !force) {
      throw new Error(`output already exists: ${target.path} (use --force to overwrite)`);
    }
    const replaceExisting = force || target.reserved;
    const bytes = atomicWriteJson(target.path, bundle, replaceExisting);
    return { path: target.path, bytes };
  } catch (exc) {
    if (target.reserved) {
      try { fs.rmSync(target.path, { force: true }); } catch { /* best effort */ }
    }
    throw exc;
  }
}

export function formatSupportBundleResult(
  result: SupportBundleResult,
  style: CliStyle = plainCliStyle,
): string[] {
  return [
    `wrote support bundle: ${result.path} (${result.bytes} bytes)`,
    "review before sharing: the bundle contains local diagnostics and configuration metadata",
  ];
}


