// P2-GAPB: the fence for outside coding agents (Claude Code, Codex). The adapter process and every command it runs read and write only the session's
// workspace and the person's own config home (<data dir>/coding-accounts/<personId>/), and reach the network only at the provider the person signed in to.
// The engine is the maintained @anthropic-ai/sandbox-runtime (`srt`, pinned, installed by the Stack with the coding component, never vendored): sandbox-exec on macOS,
// bubblewrap on Linux. Home writes one settings file per launch and wraps the launch; it builds no profile or proxy of its own.
// The CLIs' own OS sandboxes cannot nest inside this one (measured: sandbox_apply fails), so the second layer is Home's own approval gate and the default
// permission mode. Claude's bypass modes and Codex's full-access modes are never allowed (assertModeAllowed), and no setting turns that on.
// Nothing here logs a host or a person id; the adapter's stderr stays in memory (AcpClient.stderrTail) and is never written anywhere.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { dataDir } from "@/lib/paths";
import { personAgentEnv } from "@/lib/codingPersonHome";
import { codingWorkspaceRoot } from "@/lib/codingShare";
import type { AcpLaunch } from "@/lib/codingAcpClient";

// The runtime this fence is written for. It is the one place this version lives in Home (the Stack installs the program; tests/codingFence.test.ts asserts the dev dependency matches).
export const FENCE_RUNTIME = { pkg: "@anthropic-ai/sandbox-runtime", version: "0.0.84", bin: "srt" } as const;
/** What the Codex adapter must be started with inside the fence for its host-sandbox preset to be offered (Codex's own sandbox cannot start inside another). */
export const CODEX_FENCED_ENV = { CODEX_ACP_EXTERNAL_SANDBOX: "true" } as const;
/** Where the system keeps its trusted certificates as one file (macOS, Debian and Ubuntu, Fedora). */
const CA_BUNDLES = ["/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt"];
export function fenceCaBundle(exists: (path: string) => boolean = existsSync): string | null { return CA_BUNDLES.find((p) => exists(p)) ?? null; }
/** What a fenced Codex is started with. Measured on the real signed-in Codex (2026-12-26): inside the fence it cannot ask the operating system for its trusted
 * certificates, so every connection to its own service failed and the person saw "could not reach"; named the system's certificate file, it connects. */
export function codexFencedEnv(caFile: string | null = fenceCaBundle()): Record<string, string> { return { ...CODEX_FENCED_ENV, ...(caFile ? { SSL_CERT_FILE: caFile } : {}) }; }
export type FenceWorker = "claude-code" | "codex";

/** The only hosts each worker may reach: the provider the person signed in to. Anything else is refused by the runtime's proxy. */
export const PROVIDER_HOSTS: Record<FenceWorker, string[]> = {
  "claude-code": ["api.anthropic.com", "claude.ai", "platform.claude.com", "console.anthropic.com"],
  codex: ["api.openai.com", "chatgpt.com", "auth.openai.com"],
};

/** Shown when the fence cannot run. States only what is happening and what to do. */
export const FENCE_UNAVAILABLE_LINE = "This coding agent is not available on this computer right now. Ask an admin to check Settings, Accounts, then try again.";

// Modes that skip the ask or the OS sandbox. Never allowed for any worker, any person, admin included: there is no setting for them.
const FORBIDDEN_MODES = new Set(["bypasspermissions", "bypass", "dontask", "acceptedits_bypass", "danger-full-access", "dangerfullaccess", "full-access", "fullaccess", "agent-full-access", "never", "yolo"]);
const FORBIDDEN_CONFIG_IDS = new Set(["sandboxmode", "sandbox", "approvalpolicy", "approval"]);
const norm = (v: string): string => v.trim().toLowerCase().replace(/[\s_]+/g, "").replace(/-+/g, "-");

/** Throws when a caller asks an adapter for a mode that would run commands with no ask or no sandbox. */
export function assertModeAllowed(worker: string, modeId: string): void {
  if (FORBIDDEN_MODES.has(norm(modeId)) || FORBIDDEN_MODES.has(norm(modeId).replace(/-/g, ""))) throw new Error(`mode_refused:${worker}`);
}
/** Throws when a caller tries to set an adapter's own sandbox or approval option to anything but its asking default (Home sends model and effort only). */
export function assertConfigAllowed(worker: string, configId: string, value: string): void {
  if (FORBIDDEN_CONFIG_IDS.has(norm(configId))) throw new Error(`option_refused:${worker}`);
  assertModeAllowed(worker, value);
}

export interface FenceSettings {
  network: { allowedDomains: string[]; deniedDomains: string[]; /** The one socket Home serves its own tool on for this turn (macOS only: Linux cannot filter sockets by path). */ allowUnixSockets?: string[] };
  filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
}
export interface FenceInput { worker: FenceWorker; workspace: string; personBase: string; acpRoot: string; denyRoots: string[]; readExtras?: string[]; unixSockets?: string[] }

/** realpath that also works for a path that does not exist yet: the nearest existing parent is resolved, the rest is appended. */
const real = (p: string): string => {
  const abs = resolve(p); let probe = abs; const tail: string[] = [];
  while (!existsSync(probe) && dirname(probe) !== probe) { tail.unshift(probe.slice(dirname(probe).length + 1)); probe = dirname(probe); }
  try { return join(realpathSync(probe), ...tail); } catch { return abs; }
};
const uniq = (xs: string[]): string[] => [...new Set(xs)];

/** Pure: the runtime settings for one launch. Reads are denied under every user home and Home's own folders and re-opened only for what the session owns. */
export function fenceSettings(i: FenceInput): FenceSettings {
  // The person's own config home, precisely: the three folders Home creates for them (HOME, Claude's, Codex's). The program needs its login files there, and a command
  // the program starts shares its fence, so the operating system cannot tell the two apart: the ask check below (fenceRefusalOf) is what keeps the agent from asking for them.
  const own = [i.workspace, ...["home", "claude", "codex"].map((d) => join(i.personBase, d))];
  return {
    network: { allowedDomains: [...PROVIDER_HOSTS[i.worker]], deniedDomains: [], ...(i.unixSockets?.length ? { allowUnixSockets: [...i.unixSockets] } : {}) },
    filesystem: {
      denyRead: uniq(["/Users", "/Volumes", "/home", ...i.denyRoots.flatMap((r) => [r, real(r)])]),
      allowRead: uniq([...own.flatMap((p) => [p, real(p)]), i.acpRoot, real(i.acpRoot), ...(i.readExtras ?? [])]),
      allowWrite: uniq(own.flatMap((p) => [p, real(p)])),
      denyWrite: [],
    },
  };
}

/** Where the `node` program the adapters run on lives, so a node under a user home can still be read. */
function nodePrefix(env: NodeJS.ProcessEnv): string | null {
  for (const d of (env.PATH ?? "").split(delimiter)) { const p = join(d, "node"); if (d && existsSync(p)) { const r = real(p); return dirname(dirname(r)); } }
  return null;
}

const repoRoot = (): string => resolve(import.meta.dir, "..", "..", "..");
export const srtPath = (acpRoot: string): string => join(acpRoot, "node_modules", ".bin", FENCE_RUNTIME.bin);

export interface CodingFence {
  /** null when the fence can run; otherwise the plain line to show. */
  unavailable(): string | null;
  /** The launch the adapter must use for this person and session; call dispose when the process has ended. */
  wrap(launch: AcpLaunch, ctx: { worker: FenceWorker; personId: string; cwd: string; /** Exact socket paths the program may connect to: Home's own tool socket for this turn, nothing else. */ unixSockets?: string[] }): { launch: AcpLaunch; dispose(): void };
  /** Whether this fence can let the program reach one named unix socket and no other (CODE-HOMETOOL-ACP-01). Without it Home's tool is not offered inside the fence. */
  allowsOneSocket?(): boolean;
}

export interface FenceOptions { acpRoot: () => string; env?: NodeJS.ProcessEnv; denyRoots?: () => string[]; platformName?: string; selfTest?: boolean }

/**
 * Proves the runtime works here before any outside agent starts: a real sandboxed child reads a file it was given and fails to read a canary beside it.
 * Success is remembered for the life of the process; a failure is rechecked after a minute.
 */
export function runSelfTest(srt: string): boolean {
  const root = mkdtempSync(join(real(tmpdir()), "fence-selftest-"));
  const settings = join(root, "settings.json");
  try {
    const ok = join(root, "own"); const other = join(root, "other"); mkdirSync(ok); mkdirSync(other);
    writeFileSync(join(ok, "f"), "mine"); writeFileSync(join(other, "canary"), "secret");
    writeFileSync(settings, JSON.stringify({ network: { allowedDomains: [], deniedDomains: [] }, filesystem: { denyRead: [root], allowRead: [ok], allowWrite: [], denyWrite: [] } }));
    const own = spawnSync(srt, ["-s", settings, "--", "/bin/cat", join(ok, "f")], { encoding: "utf8", timeout: 20_000 });
    const out = spawnSync(srt, ["-s", settings, "--", "/bin/cat", join(other, "canary")], { encoding: "utf8", timeout: 20_000 });
    return own.status === 0 && own.stdout === "mine" && out.status !== 0 && !String(out.stdout).includes("secret");
  } catch { return false; } finally { rmSync(root, { recursive: true, force: true }); }
}

export function createFence(opts: FenceOptions): CodingFence {
  const env = opts.env ?? process.env;
  const plat = opts.platformName ?? platform();
  let verdict: { ok: boolean; at: number } | null = null;
  const unavailable = (): string | null => {
    if (plat !== "darwin" && plat !== "linux") return FENCE_UNAVAILABLE_LINE;
    const srt = srtPath(opts.acpRoot());
    if (!existsSync(srt)) return FENCE_UNAVAILABLE_LINE;
    if (opts.selfTest === false) return null;
    if (!verdict || (!verdict.ok && Date.now() - verdict.at > 60_000)) verdict = { ok: runSelfTest(srt), at: Date.now() };
    return verdict.ok ? null : FENCE_UNAVAILABLE_LINE;
  };
  return {
    unavailable,
    allowsOneSocket: () => plat === "darwin",
    wrap(launch, ctx) {
      if (unavailable()) throw new Error("fence_unavailable");
      const acpRoot = opts.acpRoot();
      const personBase = dirname(personAgentEnv(ctx.personId).CODEX_HOME!);
      const prefix = nodePrefix(env);
      const denyRoots = opts.denyRoots?.() ?? [dataDir, codingWorkspaceRoot(), repoRoot()];
      const settings = fenceSettings({ worker: ctx.worker, workspace: ctx.cwd, personBase, acpRoot, denyRoots, readExtras: prefix ? [prefix] : [], ...(plat === "darwin" && ctx.unixSockets?.length ? { unixSockets: ctx.unixSockets } : {}) });
      const dir = mkdtempSync(join(real(tmpdir()), "fence-"));
      const file = join(dir, "settings.json");
      writeFileSync(file, JSON.stringify(settings), { mode: 0o600 }); chmodSync(file, 0o600);
      return {
        launch: { cmd: srtPath(acpRoot), args: ["-s", file, "--", launch.cmd, ...launch.args], ...(launch.env || ctx.worker === "codex" ? { env: { ...(launch.env ?? {}), ...(ctx.worker === "codex" ? codexFencedEnv() : {}) } } : {}) },
        dispose: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* a leftover settings file holds only paths */ } },
      };
    },
  };
}

/** What the person reads when Home refuses an ask for a path outside their session. */
export const OUTSIDE_FOLDER_LINE = "Home said no: that is outside this session's folder. The agent can only use this session's own work folder.";
export const SIGN_IN_FOLDER_LINE = "Home said no: that is your sign-in folder. The agent works with it, but cannot read or change it by request.";

const inside = (root: string, path: string): boolean => { const r = relative(root, path); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
/** Resolves a path as the program would see it: relative to the workspace, ~ as the person's own HOME, symlinks followed as far as the path exists. */
function resolveAsk(raw: string, workspace: string, home: string): { path: string; escapes: boolean } {
  const expanded = raw === "~" || raw.startsWith("~/") ? join(home, raw.slice(1)) : raw;
  const abs = resolve(workspace, expanded);
  const resolved = real(abs);
  return { path: resolved, escapes: raw.split(/[\\/]/).includes("..") && !inside(real(workspace), resolved) };
}
/** Words in a command that name a place: absolute, ~, ./, ../ or any path with a .. step. Quotes, redirects and `=` are word breaks. */
function pathWords(command: string): string[] {
  return command.split(/[\s"'`;&|<>()=,]+/).filter((w) => w && (w.startsWith("/") || w.startsWith("~") || w.startsWith("./") || w.startsWith("../") || w.split("/").includes("..")));
}
/**
 * The ask-layer second check for outside agents (the first is the operating system fence). Returns the plain line when a file read, file write or command names
 * Home's data folder, any config home (the person's own sign-in folder too), another work folder or a way out with `..`; null otherwise. The session's own work folder is inside.
 */
export function fenceRefusalOf(ctx: { personId: string; workspace: string }, ask: { effect: string; detail?: { path?: string; command?: string } | Record<string, string> }): string | null {
  const detail = (ask.detail ?? {}) as Record<string, string | undefined>;
  const words = ask.effect === "command" ? pathWords(detail.command ?? "") : ask.effect === "read" || ask.effect === "file_read" || ask.effect === "file_write" ? (detail.path ? [detail.path] : []) : [];
  if (!words.length) return null;
  const env = personAgentEnv(ctx.personId);
  const base = dirname(env.CODEX_HOME!);
  const workspace = real(ctx.workspace);
  const own = [env.HOME!, env.CLAUDE_CONFIG_DIR!, env.CODEX_HOME!].map(real);
  const denied = ["/Users", "/Volumes", "/home", dataDir, codingWorkspaceRoot(), repoRoot(), dirname(base), dirname(dirname(dirname(ctx.workspace)))].flatMap((r) => [r, real(r)]);
  for (const word of words) {
    const { path, escapes } = resolveAsk(word, ctx.workspace, env.HOME!);
    if (inside(workspace, path) && !escapes) continue;
    if (own.some((o) => inside(o, path))) return SIGN_IN_FOLDER_LINE;
    if (escapes || denied.some((d) => inside(d, path))) return OUTSIDE_FOLDER_LINE;
  }
  return null;
}

// The one fence the running hub uses for every real adapter launch (set at startup by the coding runtime). Null until set, which means "not available".
let hubFence: CodingFence | null = null;
export function setHubFence(next: CodingFence | null): void { hubFence = next; }
export const hubFenceLine = (): string | null => (hubFence ? hubFence.unavailable() : FENCE_UNAVAILABLE_LINE);
export const hubFenceOrNull = (): CodingFence | null => hubFence;
