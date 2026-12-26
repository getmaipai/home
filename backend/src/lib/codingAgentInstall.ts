// Where the outside coding agents are, and whether they are fit to run. The Stack installs them as part of the coding component (the two ACP adapters, the Codex and Claude Code programs they
// bring, the sandbox fence tool and the secret scanner); Home downloads and installs nothing. This module only LOOKS: it answers "where is this program"
// from one place (partFolderFor / agentProgramPath), says in plain words what is missing, and keeps one Repairs item in step with what it finds.
// The Studio's dev setup keeps working: MAIPAI_ACP_DIR names the folder, MAIPAI_GITLEAKS_BIN or a program on PATH is used as it is.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ACP_ADAPTERS, ACP_WORKERS, acpRoot, type AcpWorker } from "@/lib/codingAcp";
import { listIssues, raiseIssue, resolveIssue } from "@/lib/issues";

/** The sandbox runtime that fences the outside agents (docs/dev/coding-fence.md). The version Home was tested with; the Stack installs it. */
export const FENCE_PART = { pkg: "@anthropic-ai/sandbox-runtime", version: "0.0.84", bin: "srt" } as const;
export type AgentPart = AcpWorker | "fence" | "gitleaks";
type NpmPart = AcpWorker | "fence";
const NPM_PARTS: NpmPart[] = [...ACP_WORKERS, "fence"];
const PARTS: AgentPart[] = [...NPM_PARTS, "gitleaks"];
const META = (part: NpmPart): { pkg: string; version: string; bin: string } => part === "fence" ? FENCE_PART : ACP_ADAPTERS[part];
const NAMES: Record<AgentPart, string> = { codex: "Codex", "claude-code": "Claude Code", fence: "sandbox", gitleaks: "secret check" };

/** The ONE place that says which folder holds a part. Today every part is under the ACP folder (`<data dir>/acp`, or MAIPAI_ACP_DIR) in the npm layout
 * (`node_modules/<pkg>`, `node_modules/.bin/<bin>`, `bin/gitleaks`); when the Stack lays parts out per part id, only this function changes. */
export function partFolderFor(_part: AgentPart, env: NodeJS.ProcessEnv = process.env): string { return acpRoot(env); }

export type AgentInstallState = "not_installed" | "ready" | "wrong_version" | "broken";
export interface AgentInstallStatus {
  state: AgentInstallState;
  /** Plain words: what is wrong and what to do. Null when ready. */
  line: string | null;
  /** Always null: Home installs nothing; an admin installs the parts with the Stack. Kept so screens that read it keep working. */
  action: null;
  workers: { worker: AgentPart; name: string; pinned: string | null; installed: string | null; ok: boolean }[];
  root: string;
  description: string;
}

export interface AgentLookupDeps {
  /** The folder to look in (default: partFolderFor). */
  root?: string;
  /** The PATH to look on (default: this process's). */
  path?: string;
  /** Opens a Repairs item (tests pass an in-memory one). */
  issues?: AgentIssueSink;
}

/** "darwin-arm64", "linux-x64", ...: the platform suffix of the program packages. */
export function platformKey(platform: string = process.platform, arch: string = process.arch): string { return `${platform}-${arch}`; }

const gitleaksBin = (root: string) => join(root, "bin", "gitleaks");

/** The Claude Code and Codex programs for this platform that the adapters bring. */
function programPaths(root: string, worker: AgentPart): string[] {
  const key = platformKey();
  if (worker === "claude-code") return [join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${key}`, "claude"), join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${key}-musl`, "claude")];
  if (worker !== "codex") return [];
  const base = join(root, "node_modules", "@openai", `codex-${key}`, "vendor");
  try { return readdirSync(base).map((triple) => join(base, triple, "bin", "codex")); } catch { return []; }
}
const installedVersion = (root: string, pkg: string): string | null => {
  try { return (JSON.parse(readFileSync(join(root, "node_modules", pkg, "package.json"), "utf8")) as { version?: string }).version ?? null; } catch { return null; }
};

export type AgentProgram = "claude" | "codex" | "srt" | "gitleaks";
/** The one answer to "where is the claude, codex, srt or gitleaks program": this hub's own folder first, then (gitleaks) MAIPAI_GITLEAKS_BIN, then the PATH the
 * caller gives (a program the person installed themselves). A fresh hub with nothing on PATH still finds the Stack's. Null when it is nowhere. */
export function agentProgramPath(program: AgentProgram, opts: { root?: string; path?: string } = {}): string | null {
  const part: AgentPart = program === "claude" ? "claude-code" : program === "srt" ? "fence" : program;
  const root = opts.root ?? partFolderFor(part);
  if (program === "gitleaks" && existsSync(gitleaksBin(root))) return gitleaksBin(root);
  const bundled = programPaths(root, part).find((candidate) => existsSync(candidate));
  if (bundled) return bundled;
  const shim = join(root, "node_modules", ".bin", program);
  if (program !== "gitleaks" && existsSync(shim)) return shim;
  if (program === "gitleaks" && process.env.MAIPAI_GITLEAKS_BIN) return process.env.MAIPAI_GITLEAKS_BIN;
  return Bun.which(program, { PATH: opts.path ?? process.env.PATH ?? "" } as never);
}

const DESCRIPTION = "Optional. Lets Codex and Claude Code work inside Home's Code app, using your own ChatGPT or Claude sign-in, fenced to their own folders. It comes with the coding component, which an admin installs with the Stack; Home does not download it.";

/** Reads what is on disk. Never changes anything. */
export function agentInstallStatus(deps: AgentLookupDeps = {}): AgentInstallStatus {
  const workers = PARTS.map((part) => {
    const root = deps.root ?? partFolderFor(part);
    if (part === "gitleaks") {
      const found = agentProgramPath("gitleaks", { root, ...(deps.path !== undefined ? { path: deps.path } : {}) });
      return { worker: part, name: NAMES[part], pinned: null, installed: found ? "on this computer" : null, ok: found !== null };
    }
    const meta = META(part);
    const installed = installedVersion(root, meta.pkg);
    const present = installed !== null;
    const ok = installed === meta.version && existsSync(join(root, "node_modules", ".bin", meta.bin)) && (part === "fence" || programPaths(root, part).some((p) => existsSync(p)));
    return { worker: part, name: NAMES[part], pinned: meta.version, installed, ok: present && ok };
  });
  const base = { workers, root: deps.root ?? partFolderFor("codex"), description: DESCRIPTION, action: null } as const;
  const adapters = workers.filter((w) => w.worker === "codex" || w.worker === "claude-code");
  if (adapters.every((w) => w.installed === null)) return { ...base, state: "not_installed", line: "The coding component is not installed on this home yet, so Codex and Claude Code are off. Ask an admin to install the coding component with the Stack, then check again." };
  const old = workers.find((w) => w.pinned !== null && w.installed !== null && w.installed !== w.pinned);
  if (old) return { ...base, state: "wrong_version", line: `An update to the coding component is available: the ${old.name} helper on this home is version ${old.installed}, but this Home needs ${old.pinned}. Ask an admin to update the coding component with the Stack.` };
  const missing = workers.find((w) => !w.ok);
  if (missing) return { ...base, state: "broken", line: `The coding component is incomplete: the ${missing.name} ${missing.worker === "gitleaks" ? "tool is" : "helper is"} ${missing.installed === null ? "not installed" : "missing some of its files"}. Ask an admin to repair the coding component with the Stack.` };
  return { ...base, state: "ready", line: null };
}

/** One Repairs item (lib/issues.ts) for a program that is missing some files or is the wrong version. A hub that never added the optional agents has none. */
export interface AgentIssueSink { raise(line: string): void; resolve(): void }
const ISSUE = { source: "coding", key: "agents_install" } as const;
const realIssues: AgentIssueSink = {
  raise: (line) => { void raiseIssue({ source: ISSUE.source, key: ISSUE.key, severity: "warning", title: "The coding component needs attention", detail: line }).catch(() => undefined); },
  resolve: () => { try { if (listIssues().some((i) => i.source === ISSUE.source && i.key === ISSUE.key)) resolveIssue(ISSUE.source, ISSUE.key, { suppressNotification: true }); } catch { /* closes on the next check */ } },
};
export function syncAgentsIssue(status: AgentInstallStatus, sink: AgentIssueSink = realIssues): void {
  if (status.state === "broken" || status.state === "wrong_version") { if (status.line) sink.raise(status.line); }
  else sink.resolve();
}
