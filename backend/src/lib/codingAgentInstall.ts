// P2 gap A: install, check and update of the outside coding agents (Codex and Claude Code) on any hub, fresh or wiped.
//
// What is installed: the two ACP adapters (versions pinned in lib/acpPins/package.json, the same ones lib/codingAcp.ts names) and, because the adapters
// bring them, the Codex program and the Claude Code program for this computer's platform. Everything lands in the hub's own folder (acpRoot(): <data>/acp),
// never in the operator's global npm, bun or PATH locations, and the adapters launch from there.
// How it is pinned: lib/acpPins/bun.lock names every package with the registry's SHA-512, for every platform (macOS and Linux, arm64 and x64). pins.json holds
// the SHA-256 of that lock, so Home refuses a lock that was edited. The install runs `bun install --frozen-lockfile --ignore-scripts` from a staging copy,
// which fails on any hash that does not match, then Home checks the versions and programs on disk and swaps the staging folder in. Nothing is vendored in
// the repository: the download happens only when an admin presses Install or Update. Roles in the wizard and Settings: optional add-on, never required.
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { createHash } from "node:crypto";
import { appendLogLine } from "@/lib/log";
import { agentsInstallRunning, setAgentsInstall } from "@/lib/installStatus";
import { listIssues, raiseIssue, registerFixHandler, resolveIssue } from "@/lib/issues";
import { ACP_ADAPTERS, ACP_WORKERS, acpRoot, type AcpWorker } from "@/lib/codingAcp";

const PINS_DIR = join(import.meta.dir, "acpPins");
/** The sandbox runtime that fences the outside agents (docs/dev/coding-fence.md). It is part of the same add-on: without it the outside agents are off. */
export const FENCE_PART = { pkg: "@anthropic-ai/sandbox-runtime", version: "0.0.84", bin: "srt" } as const;
/** `gitleaks` is the secret check in front of Push, pull requests and folder uploads; it is a downloaded program, pinned in acpPins/gitleaks.json. */
export type AgentPart = AcpWorker | "fence" | "gitleaks";
type NpmPart = AcpWorker | "fence";
const NPM_PARTS: NpmPart[] = [...ACP_WORKERS, "fence"];
const PARTS: AgentPart[] = [...NPM_PARTS, "gitleaks"];
const META = (part: NpmPart): { pkg: string; version: string; bin: string } => part === "fence" ? FENCE_PART : ACP_ADAPTERS[part];
const NAMES: Record<AgentPart, string> = { codex: "Codex", "claude-code": "Claude Code", fence: "sandbox", gitleaks: "secret check" };

export type AgentInstallState = "not_installed" | "ready" | "wrong_version" | "broken" | "installing" | "failed";
export interface AgentInstallStatus {
  state: AgentInstallState;
  /** Plain words: what is wrong and what to do. Null when ready. */
  line: string | null;
  /** The button to show, if any. */
  action: "install" | "update" | null;
  workers: { worker: AgentPart; name: string; pinned: string; installed: string | null; ok: boolean }[];
  root: string;
  /** Where the files go and how it is checked, for the add-on row. */
  description: string;
}

export interface AgentInstallDeps {
  /** The hub-owned folder (default <data>/acp). */
  root?: string;
  /** Runs the pinned install inside `dir`, which already holds package.json and bun.lock. */
  run?: (dir: string, env: Record<string, string>) => Promise<{ ok: boolean; detail?: string }>;
  /** The program that runs the adapters (they start with a node shebang): Node on PATH, else Bun. Null when neither is here. */
  runtime?: () => string | null;
  /** The PATH to look for a secret check tool the person put there themselves (default: this process's PATH). */
  path?: string;
  /** True while an outside agent session runs from this folder; the swap waits. Default: none (the ACP launcher registers one). */
  agentsInUse?: () => boolean;
  /** Where a failed or broken install is reported: one Repairs item (lib/issues.ts). Tests pass an in-memory one. */
  issues?: AgentIssueSink;
  /** Gets one release file; tests return a fixture archive. */
  fetchAsset?: (url: string) => Promise<Uint8Array>;
  /** Where package.json, bun.lock and pins.json are (tests point at a copy). */
  pinsDir?: string;
}

/** "darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64": the platform suffix of the program packages. */
export function platformKey(platform: string = process.platform, arch: string = process.arch): string { return `${platform}-${arch}`; }

interface GitleaksPin { version: string; assets: Record<string, { url: string; sha256: string }> }
export const gitleaksPin = (pinsDir: string = PINS_DIR): GitleaksPin => JSON.parse(readFileSync(join(pinsDir, "gitleaks.json"), "utf8")) as GitleaksPin;
const gitleaksBin = (root: string) => join(root, "bin", "gitleaks");
const gitleaksStamp = (root: string) => join(root, "bin", "gitleaks.json");

export function agentPins(pinsDir: string = PINS_DIR): Record<AgentPart, { pkg: string; version: string }> & { lockMatches: boolean } {
  const pkg = JSON.parse(readFileSync(join(pinsDir, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  const recorded = (JSON.parse(readFileSync(join(pinsDir, "pins.json"), "utf8")) as { lockSha256: string }).lockSha256;
  const lock = readFileSync(join(pinsDir, "bun.lock"));
  const out = {} as Record<AgentPart, { pkg: string; version: string }>;
  for (const part of NPM_PARTS) out[part] = { pkg: META(part).pkg, version: pkg.dependencies[META(part).pkg] ?? "" };
  out.gitleaks = { pkg: "gitleaks", version: gitleaksPin(pinsDir).version };
  return { ...out, lockMatches: createHash("sha256").update(lock).digest("hex") === recorded };
}

function installedVersion(root: string, pkg: string): string | null {
  if (pkg === "gitleaks") { try { return existsSync(gitleaksBin(root)) ? (JSON.parse(readFileSync(gitleaksStamp(root), "utf8")) as { version?: string }).version ?? null : null; } catch { return null; } }
  try { return (JSON.parse(readFileSync(join(root, "node_modules", pkg, "package.json"), "utf8")) as { version?: string }).version ?? null; } catch { return null; }
}
/** The Claude Code and Codex programs for this platform that the adapters bring. */
function programPaths(root: string, worker: AgentPart): string[] {
  if (worker === "fence" || worker === "gitleaks") return [];
  const key = platformKey();
  if (worker === "claude-code") return [join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${key}`, "claude"), join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${key}-musl`, "claude")];
  const base = join(root, "node_modules", "@openai", `codex-${key}`, "vendor");
  try { return readdirSync(base).map((triple) => join(base, triple, "bin", "codex")); } catch { return []; }
}
const programOk = (root: string, worker: AgentPart) => worker === "fence" || worker === "gitleaks" || programPaths(root, worker).some((path) => existsSync(path));
const binOk = (root: string, worker: AgentPart) => worker === "gitleaks" ? existsSync(gitleaksBin(root)) : existsSync(join(root, "node_modules", ".bin", META(worker).bin));

export type AgentProgram = "claude" | "codex" | "srt" | "gitleaks";
const PROGRAM_WORKER: Record<AgentProgram, AgentPart> = { claude: "claude-code", codex: "codex", srt: "fence", gitleaks: "gitleaks" };
/** The one place that answers "where is the claude or codex program": this hub's own install folder first (the program the adapter brought, for this platform),
 * then the .bin entry there, then the PATH the caller gives (a computer where the person installed it themselves). A fresh hub with nothing on PATH still finds it. */
export function agentProgramPath(program: AgentProgram, opts: { root?: string; path?: string } = {}): string | null {
  const root = opts.root ?? acpRoot();
  if (program === "gitleaks" && existsSync(gitleaksBin(root))) return gitleaksBin(root);
  const bundled = programPaths(root, PROGRAM_WORKER[program]).find((candidate) => existsSync(candidate));
  if (bundled) return bundled;
  const shim = join(root, "node_modules", ".bin", program);
  if (program !== "gitleaks" && existsSync(shim)) return shim;
  return Bun.which(program, { PATH: opts.path ?? process.env.PATH ?? "" } as never);
}

const DESCRIPTION = "Optional. Lets Codex and Claude Code work inside Home's Code app, using your own ChatGPT or Claude sign-in, fenced to their own folders. Home downloads the two helper programs, the Codex and Claude Code programs they use and the sandbox that fences them (about 800 MB), plus the secret check that runs before anything is pushed. Everything goes into its own data folder and is checked against fixed checksums. Nothing is installed anywhere else on this computer.";

let running: Promise<AgentInstallStatus> | null = null;
/** S6: progress is the install strip (lib/installStatus.ts), and trouble is one Repairs item; this module keeps no state of its own beyond the one-run-at-a-time promise. */
export interface AgentIssueSink { raise(line: string): void; resolve(): void; failure(): string | null }
const ISSUE = { source: "coding", key: "agents_install" } as const;
const realIssues: AgentIssueSink = {
  raise: (line) => { void raiseIssue({ source: ISSUE.source, key: ISSUE.key, severity: "warning", title: "The coding agents need attention", detail: line, fix: { label: "Install or update", action: "coding.agents_install" } }).catch(() => undefined); },
  resolve: () => { try { resolveIssue(ISSUE.source, ISSUE.key, { suppressNotification: true }); } catch { /* closes on the next good run */ } },
  failure: () => { try { return listIssues().find((i) => i.source === ISSUE.source && i.key === ISSUE.key)?.detail ?? null; } catch { return null; } },
};
registerFixHandler("coding.agents_install", async () => { await installAgents(); });
/** Keeps the Repairs item in step with what is on disk: raised for a broken or out-of-date install, closed when ready or when nothing was ever installed. */
export function syncAgentsIssue(status: AgentInstallStatus, sink: AgentIssueSink = realIssues): void {
  if (status.state === "broken" || status.state === "wrong_version" || status.state === "failed") { if (status.line) sink.raise(status.line); }
  else if (status.state === "ready" || status.state === "not_installed") sink.resolve();
}

export function agentInstallStatus(deps: AgentInstallDeps = {}): AgentInstallStatus {
  return running || agentsInstallRunning() ? { ...computeStatus(deps), state: "installing", line: "Installing the coding agents. This takes a few minutes.", action: null } : computeStatus(deps);
}

function computeStatus(deps: AgentInstallDeps): AgentInstallStatus {
  const root = deps.root ?? acpRoot();
  const pins = agentPins(deps.pinsDir);
  const workers = PARTS.map((worker) => {
    const installed = installedVersion(root, worker === "gitleaks" ? "gitleaks" : META(worker).pkg);
    if (worker === "gitleaks" && installed === null) {
      // A secret check the person put on this computer themselves (their PATH, or MAIPAI_GITLEAKS_BIN) works as it is; Home shows it as present.
      const own = process.env.MAIPAI_GITLEAKS_BIN || Bun.which("gitleaks", { PATH: deps.path ?? process.env.PATH ?? "" } as never);
      if (own) return { worker, name: NAMES[worker], pinned: pins[worker].version, installed: "on this computer", ok: true };
    }
    return { worker, name: NAMES[worker], pinned: pins[worker].version, installed, ok: installed === pins[worker].version && binOk(root, worker) && programOk(root, worker) };
  });
  const base = { workers, root, description: DESCRIPTION };
  if (workers.filter((w) => w.worker !== "gitleaks").every((w) => w.installed === null)) {
    const failure = (deps.issues ?? realIssues).failure();
    if (failure) return { ...base, state: "failed", line: failure, action: "install" };
    return { ...base, state: "not_installed", line: "The Codex and Claude Code helpers are not installed on this home. Press Install to add them (optional).", action: "install" };
  }
  const old = workers.find((w) => w.installed !== null && w.installed !== "on this computer" && w.installed !== w.pinned);
  if (old) return { ...base, state: "wrong_version", line: `The ${old.name} helper on this home is version ${old.installed}, but this Home needs ${old.pinned}. Press Update to install the right one.`, action: "update" };
  const missing = workers.find((w) => !w.ok);
  if (missing) return { ...base, state: "broken", line: `The ${missing.name} helper is missing some of its files. Press Update to reinstall it.`, action: "update" };
  return { ...base, state: "ready", line: null, action: null };
}

const fail = (line: string, deps: AgentInstallDeps = {}): AgentInstallStatus => { (deps.issues ?? realIssues).raise(line); return { ...computeStatus(deps), state: "failed", line, action: "install" }; };
/** Set by the ACP launcher: true while an outside agent is running. */
let inUse: () => boolean = () => false;
export function setAgentsInUseCheck(check: (() => boolean) | null): void { inUse = check ?? (() => false); }

function findRuntime(): string | null {
  const node = Bun.which("node"); if (node) return node;
  const bun = Bun.which("bun") ?? (basename(process.execPath).startsWith("bun") ? process.execPath : null);
  return bun;
}

async function bunInstall(dir: string, env: Record<string, string>): Promise<{ ok: boolean; detail?: string }> {
  const bun = Bun.which("bun") ?? (basename(process.execPath).startsWith("bun") ? process.execPath : null);
  if (!bun) return { ok: false, detail: "no bun" };
  const child = Bun.spawn([bun, "install", "--frozen-lockfile", "--ignore-scripts", "--production"], { cwd: dir, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), 10 * 60_000);
  try {
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return code === 0 ? { ok: true } : { ok: false, detail: `${out}${err}`.slice(-600) };
  } finally { clearTimeout(timer); }
}

/** Replaces the symlink bun leaves in .bin with a launcher that names the runtime, so the adapters start without a global Node. */
function writeLaunchers(root: string, runtime: string): void {
  for (const worker of NPM_PARTS) {
    const meta = META(worker);
    const pkgJson = JSON.parse(readFileSync(join(root, "node_modules", meta.pkg, "package.json"), "utf8")) as { bin?: Record<string, string> | string };
    const rel = typeof pkgJson.bin === "string" ? pkgJson.bin : pkgJson.bin?.[meta.bin] ?? "dist/index.js";
    // Relative to the launcher itself: the folder is built in a staging place and renamed into position.
    const target = `$(dirname "$0")/../${meta.pkg}/${rel}`;
    const bin = join(root, "node_modules", ".bin", meta.bin);
    mkdirSync(dirname(bin), { recursive: true });
    rmSync(bin, { force: true });
    // The runtime is looked up each start (Node, then Bun), so an upgrade of Node never leaves a launcher pointing at a path that is gone; the path found at install time is the last resort.
    writeFileSync(bin, `#!/bin/sh\nrt="$(command -v node 2>/dev/null || command -v bun 2>/dev/null || echo "${runtime}")"\nexec "$rt" "${target}" "$@"\n`);
    chmodSync(bin, 0o755);
  }
}

const realFetchAsset = async (url: string): Promise<Uint8Array> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** Downloads the pinned gitleaks for this platform, checks its SHA-256 before unpacking, and leaves bin/gitleaks plus a stamp. Returns a plain failure line, or null when it worked. */
async function installGitleaks(staging: string, pinsDir: string, getAsset: (url: string) => Promise<Uint8Array>): Promise<string | null> {
  const pin = gitleaksPin(pinsDir);
  const asset = pin.assets[platformKey()];
  if (!asset) return `The secret check (gitleaks) has no download for this kind of computer (${platformKey()}). Nothing was changed.`;
  let bytes: Uint8Array;
  try { bytes = await getAsset(asset.url); }
  catch (error) { appendLogLine(`gitleaks download failed: ${error instanceof Error ? error.message : String(error)}`); return "Home could not download the secret check. Check that this computer is online, then press Install again."; }
  if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) return "The downloaded secret check did not match its fixed checksum, so Home threw it away. Nothing was changed. Press Install again; if it repeats, update Home.";
  const bin = join(staging, "bin");
  mkdirSync(bin, { recursive: true });
  const archive = join(staging, "gitleaks.download.tgz");
  writeFileSync(archive, bytes);
  const unpacked = Bun.spawnSync(["tar", "xzf", archive, "-C", bin, "gitleaks"]);
  rmSync(archive, { force: true });
  if (unpacked.exitCode !== 0 || !existsSync(gitleaksBin(staging))) return "Home could not unpack the secret check. Nothing was changed. Press Install again.";
  chmodSync(gitleaksBin(staging), 0o755);
  writeFileSync(gitleaksStamp(staging), JSON.stringify({ version: pin.version, sha256: asset.sha256 }));
  return null;
}

/** Installs or updates both adapters from the pinned lock. One run at a time; a second press gets the same run. Always answers with the new status. */
export function installAgents(deps: AgentInstallDeps = {}): Promise<AgentInstallStatus> {
  if (running) return running;
  setAgentsInstall(true);
  running = (async (): Promise<AgentInstallStatus> => {
    const root = deps.root ?? acpRoot();
    const f = (line: string) => fail(line, { ...deps, root });
    const pinsDir = deps.pinsDir ?? PINS_DIR;
    const pins = agentPins(pinsDir);
    if (!pins.lockMatches) return f("The pinned list of coding agent files has changed since this Home was built, so Home will not download from it. Update Home, then try again.");
    const runtime = (deps.runtime ?? findRuntime)();
    if (!runtime) return f("The coding agents need Node.js on this computer to run, and Home could not find it. Install Node.js, then press Install again.");
    // Home replaces the whole folder, so it only does that to a folder it made (marker) or an empty or missing one, never one that holds someone else's files.
    if (existsSync(root) && !existsSync(join(root, ".maipai-agents.json")) && readdirSync(root).length > 0) return f(`The folder ${root} already holds files Home did not put there, so Home will not replace it. Point MAIPAI_ACP_DIR at an empty folder, or move those files, then press Install again.`);
    if ((deps.agentsInUse ?? inUse)()) return f("A coding agent is running right now, and updating would pull its files out from under it. Finish or stop the coding session, then press Update again.");
    const staging = `${root}.new-${process.pid}`;
    const cache = join(dirname(root), "acp-cache");
    try {
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });
      for (const file of ["package.json", "bun.lock"]) cpSync(join(pinsDir, file), join(staging, file));
      const result = await (deps.run ?? bunInstall)(staging, { BUN_INSTALL_CACHE_DIR: cache, npm_config_cache: cache });
      if (!result.ok) {
        appendLogLine(`coding agents install failed: ${result.detail ?? "unknown"}`);
        return f("Home could not download the coding agents. Check that this computer is online, then press Install again.");
      }
      for (const worker of NPM_PARTS) {
        const found = installedVersion(staging, META(worker).pkg);
        if (found !== pins[worker].version) return f(`The downloaded ${NAMES[worker]} helper is version ${found ?? "unknown"}, not the ${pins[worker].version} this Home needs. Nothing was changed. Press Install again; if it keeps happening, update Home.`);
        if (!programOk(staging, worker)) return f(`The ${NAMES[worker]} program for this computer (${platformKey()}) was not in the download. Nothing was changed. This kind of computer may not be supported yet.`);
      }
      writeLaunchers(staging, runtime);
      const secret = await installGitleaks(staging, pinsDir, deps.fetchAsset ?? realFetchAsset);
      if (secret) return f(secret);
      const old = `${root}.old-${process.pid}`;
      rmSync(old, { recursive: true, force: true });
      if (existsSync(root)) renameSync(root, old);
      try { renameSync(staging, root); } catch (error) { if (existsSync(old)) renameSync(old, root); throw error; }
      rmSync(old, { recursive: true, force: true });
      writeFileSync(join(root, ".maipai-agents.json"), JSON.stringify({ lockSha256: createHash("sha256").update(readFileSync(join(pinsDir, "bun.lock"))).digest("hex"), installedAt: new Date().toISOString() }));
      (deps.issues ?? realIssues).resolve();
      return computeStatus({ ...deps, root });
    } catch (error) {
      appendLogLine(`coding agents install error: ${error instanceof Error ? error.message : String(error)}`);
      return f("Home could not finish installing the coding agents. Press Install again; if it fails twice, check the disk has about 1 GB free.");
    } finally { rmSync(staging, { recursive: true, force: true }); rmSync(cache, { recursive: true, force: true }); /* the download cache would double the disk use */ }
  })().finally(() => { running = null; setAgentsInstall(false); });
  return running;
}

export const __resetAgentInstallForTests = () => { running = null; setAgentsInstall(false); inUse = () => false; };
