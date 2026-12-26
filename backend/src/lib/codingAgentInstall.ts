// P2 gap A: install, check and update of the outside coding agents (Codex and Claude Code) on any hub, fresh or wiped.
//
// What is installed: the two ACP adapters (versions pinned in lib/acpPins/package.json, the same ones lib/codingAcp.ts names) and, because the adapters
// bring them, the Codex program and the Claude Code program for this computer's platform. Everything lands in the hub's own folder (acpRoot(): <data>/acp),
// never in the operator's global npm, bun or PATH locations, and the adapters launch from there.
// How it is pinned: lib/acpPins/bun.lock names every package with the registry's SHA-512, for every platform (macOS and Linux, arm64 and x64). pins.json holds
// the SHA-256 of that lock, so Home refuses a lock that was edited. The install runs `bun install --frozen-lockfile --ignore-scripts` from a staging copy,
// which fails on any hash that does not match, then Home checks the versions and programs on disk and swaps the staging folder in. Nothing is vendored in
// the repository: the download happens only when an admin presses Install or Update. Roles in the wizard and Settings: optional add-on, never required.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { createHash } from "node:crypto";
import { appendLogLine } from "@/lib/log";
import { ACP_ADAPTERS, ACP_WORKERS, acpRoot, type AcpWorker } from "@/lib/codingAcp";

const PINS_DIR = join(import.meta.dir, "acpPins");
/** The sandbox runtime that fences the outside agents (docs/dev/coding-fence.md). It is part of the same add-on: without it the outside agents are off. */
export const FENCE_PART = { pkg: "@anthropic-ai/sandbox-runtime", version: "0.0.84", bin: "srt" } as const;
export type AgentPart = AcpWorker | "fence";
const PARTS: AgentPart[] = [...ACP_WORKERS, "fence"];
const META = (part: AgentPart): { pkg: string; version: string; bin: string } => part === "fence" ? FENCE_PART : ACP_ADAPTERS[part];
const NAMES: Record<AgentPart, string> = { codex: "Codex", "claude-code": "Claude Code", fence: "sandbox" };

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
  /** Where package.json, bun.lock and pins.json are (tests point at a copy). */
  pinsDir?: string;
}

/** "darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64": the platform suffix of the program packages. */
export function platformKey(platform: string = process.platform, arch: string = process.arch): string { return `${platform}-${arch}`; }

export function agentPins(pinsDir: string = PINS_DIR): Record<AgentPart, { pkg: string; version: string }> & { lockMatches: boolean } {
  const pkg = JSON.parse(readFileSync(join(pinsDir, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  const recorded = (JSON.parse(readFileSync(join(pinsDir, "pins.json"), "utf8")) as { lockSha256: string }).lockSha256;
  const lock = readFileSync(join(pinsDir, "bun.lock"));
  const out = {} as Record<AgentPart, { pkg: string; version: string }>;
  for (const part of PARTS) out[part] = { pkg: META(part).pkg, version: pkg.dependencies[META(part).pkg] ?? "" };
  return { ...out, lockMatches: createHash("sha256").update(lock).digest("hex") === recorded };
}

function installedVersion(root: string, pkg: string): string | null {
  try { return (JSON.parse(readFileSync(join(root, "node_modules", pkg, "package.json"), "utf8")) as { version?: string }).version ?? null; } catch { return null; }
}
/** The Claude Code and Codex programs for this platform that the adapters bring. */
function programPaths(root: string, worker: AgentPart): string[] {
  if (worker === "fence") return [];
  const key = platformKey();
  if (worker === "claude-code") return [join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${key}`, "claude"), join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${key}-musl`, "claude")];
  const base = join(root, "node_modules", "@openai", `codex-${key}`, "vendor");
  try { return (require("node:fs").readdirSync(base) as string[]).map((triple) => join(base, triple, "bin", "codex")); } catch { return []; }
}
const programOk = (root: string, worker: AgentPart) => worker === "fence" || programPaths(root, worker).some((path) => existsSync(path));
const binOk = (root: string, worker: AgentPart) => existsSync(join(root, "node_modules", ".bin", META(worker).bin));

export type AgentProgram = "claude" | "codex" | "srt";
const PROGRAM_WORKER: Record<AgentProgram, AgentPart> = { claude: "claude-code", codex: "codex", srt: "fence" };
/** The one place that answers "where is the claude or codex program": this hub's own install folder first (the program the adapter brought, for this platform),
 * then the .bin entry there, then the PATH the caller gives (a computer where the person installed it themselves). A fresh hub with nothing on PATH still finds it. */
export function agentProgramPath(program: AgentProgram, opts: { root?: string; path?: string } = {}): string | null {
  const root = opts.root ?? acpRoot();
  const bundled = programPaths(root, PROGRAM_WORKER[program]).find((candidate) => existsSync(candidate));
  if (bundled) return bundled;
  const shim = join(root, "node_modules", ".bin", program);
  if (existsSync(shim)) return shim;
  return Bun.which(program, { PATH: opts.path ?? process.env.PATH ?? "" } as never);
}

const DESCRIPTION = "Optional. Lets Codex and Claude Code work inside Home's Code app, using your own ChatGPT or Claude sign-in, fenced to their own folders. Home downloads the two helper programs, the Codex and Claude Code programs they use and the sandbox that fences them (about 800 MB) into its own data folder, checked against fixed checksums. Nothing is installed anywhere else on this computer.";

let running: Promise<AgentInstallStatus> | null = null;
let lastFailure: string | null = null;

export function agentInstallStatus(deps: AgentInstallDeps = {}): AgentInstallStatus {
  return running ? { ...computeStatus(deps), state: "installing", line: "Installing the coding agents. This takes a few minutes.", action: null } : computeStatus(deps);
}

function computeStatus(deps: AgentInstallDeps): AgentInstallStatus {
  const root = deps.root ?? acpRoot();
  const pins = agentPins(deps.pinsDir);
  const workers = PARTS.map((worker) => {
    const installed = installedVersion(root, META(worker).pkg);
    return { worker, name: NAMES[worker], pinned: pins[worker].version, installed, ok: installed === pins[worker].version && binOk(root, worker) && programOk(root, worker) };
  });
  const base = { workers, root, description: DESCRIPTION };
  if (workers.every((w) => w.installed === null)) {
    if (lastFailure) return { ...base, state: "failed", line: lastFailure, action: "install" };
    return { ...base, state: "not_installed", line: "The Codex and Claude Code helpers are not installed on this home. Press Install to add them (optional).", action: "install" };
  }
  const old = workers.find((w) => w.installed !== null && w.installed !== w.pinned);
  if (old) return { ...base, state: "wrong_version", line: `The ${old.name} helper on this home is version ${old.installed}, but this Home needs ${old.pinned}. Press Update to install the right one.`, action: "update" };
  const missing = workers.find((w) => !w.ok);
  if (missing) return { ...base, state: "broken", line: `The ${missing.name} helper is missing some of its files. Press Update to reinstall it.`, action: "update" };
  return { ...base, state: "ready", line: null, action: null };
}

const fail = (line: string): AgentInstallStatus => { lastFailure = line; return { ...computeStatus({}), state: "failed", line, action: "install" }; };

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
  for (const worker of PARTS) {
    const meta = META(worker);
    const pkgJson = JSON.parse(readFileSync(join(root, "node_modules", meta.pkg, "package.json"), "utf8")) as { bin?: Record<string, string> | string };
    const rel = typeof pkgJson.bin === "string" ? pkgJson.bin : pkgJson.bin?.[meta.bin] ?? "dist/index.js";
    // Relative to the launcher itself: the folder is built in a staging place and renamed into position.
    const target = `$(dirname "$0")/../${meta.pkg}/${rel}`;
    const bin = join(root, "node_modules", ".bin", meta.bin);
    mkdirSync(dirname(bin), { recursive: true });
    rmSync(bin, { force: true });
    writeFileSync(bin, `#!/bin/sh\nexec "${runtime}" "${target}" "$@"\n`);
    chmodSync(bin, 0o755);
  }
}

/** Installs or updates both adapters from the pinned lock. One run at a time; a second press gets the same run. Always answers with the new status. */
export function installAgents(deps: AgentInstallDeps = {}): Promise<AgentInstallStatus> {
  if (running) return running;
  running = (async (): Promise<AgentInstallStatus> => {
    const root = deps.root ?? acpRoot();
    const pinsDir = deps.pinsDir ?? PINS_DIR;
    const pins = agentPins(pinsDir);
    if (!pins.lockMatches) return fail("The pinned list of coding agent files has changed since this Home was built, so Home will not download from it. Update Home, then try again.");
    const runtime = (deps.runtime ?? findRuntime)();
    if (!runtime) return fail("The coding agents need Node.js on this computer to run, and Home could not find it. Install Node.js, then press Install again.");
    const staging = `${root}.new-${process.pid}`;
    try {
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });
      for (const file of ["package.json", "bun.lock"]) cpSync(join(pinsDir, file), join(staging, file));
      const cache = join(dirname(root), "acp-cache");
      const result = await (deps.run ?? bunInstall)(staging, { BUN_INSTALL_CACHE_DIR: cache, npm_config_cache: cache });
      if (!result.ok) {
        appendLogLine(`coding agents install failed: ${result.detail ?? "unknown"}`);
        return fail("Home could not download the coding agents. Check that this computer is online, then press Install again.");
      }
      for (const worker of PARTS) {
        const found = installedVersion(staging, META(worker).pkg);
        if (found !== pins[worker].version) return fail(`The downloaded ${NAMES[worker]} helper is version ${found ?? "unknown"}, not the ${pins[worker].version} this Home needs. Nothing was changed. Press Install again; if it keeps happening, update Home.`);
        if (!programOk(staging, worker)) return fail(`The ${NAMES[worker]} program for this computer (${platformKey()}) was not in the download. Nothing was changed. This kind of computer may not be supported yet.`);
      }
      writeLaunchers(staging, runtime);
      const old = `${root}.old-${process.pid}`;
      rmSync(old, { recursive: true, force: true });
      if (existsSync(root)) renameSync(root, old);
      try { renameSync(staging, root); } catch (error) { if (existsSync(old)) renameSync(old, root); throw error; }
      rmSync(old, { recursive: true, force: true });
      writeFileSync(join(root, ".maipai-agents.json"), JSON.stringify({ lockSha256: createHash("sha256").update(readFileSync(join(pinsDir, "bun.lock"))).digest("hex"), installedAt: new Date().toISOString() }));
      rmSync(cache, { recursive: true, force: true }); // the download cache would double the disk use
      lastFailure = null;
      return computeStatus({ ...deps, root });
    } catch (error) {
      appendLogLine(`coding agents install error: ${error instanceof Error ? error.message : String(error)}`);
      return fail("Home could not finish installing the coding agents. Press Install again; if it fails twice, check the disk has about 1 GB free.");
    } finally { rmSync(staging, { recursive: true, force: true }); }
  })().finally(() => { running = null; });
  return running;
}

export const __resetAgentInstallForTests = () => { running = null; lastFailure = null; };
