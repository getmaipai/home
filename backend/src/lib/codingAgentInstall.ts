// Where the outside coding agents are, and whether they are fit to run. The Stack installs them as part of the coding component (the two ACP adapters, the Codex and Claude Code programs they
// bring, the sandbox fence tool and the secret scanner); Home downloads and installs nothing. This module only LOOKS: it answers "where is this program"
// from one place (partFolderFor / agentProgramPath) and says in plain words which programs are there. It does not judge versions or raise Repairs items: the Stack
// serves a component's state and health, and Repairs comes from the Stack's health sync, not from a route here (see docs/dev/coding-agents-install.md).
// The Studio's dev setup keeps working: MAIPAI_ACP_DIR names the folder, MAIPAI_GITLEAKS_BIN or a program on PATH is used as it is.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ACP_ADAPTERS, ACP_WORKERS, acpRoot, type AcpWorker } from "@/lib/codingAcp";

export type AgentPart = AcpWorker | "fence" | "gitleaks";
const PARTS: AgentPart[] = [...ACP_WORKERS, "fence", "gitleaks"];
const NAMES: Record<AgentPart, string> = { codex: "Codex", "claude-code": "Claude Code", fence: "sandbox", gitleaks: "secret check" };

/** The ONE place that says which folder holds a part. Today every part is under the ACP folder (`<data dir>/acp`, or MAIPAI_ACP_DIR) in the npm layout
 * (`node_modules/<pkg>`, `node_modules/.bin/<bin>`, `bin/gitleaks`); when the Stack lays parts out per part id, only this function changes. */
export function partFolderFor(_part: AgentPart, env: NodeJS.ProcessEnv = process.env): string { return acpRoot(env); }

/** What is on disk, not a verdict on versions: the Stack says whether the coding component is current. */
export type AgentInstallState = "not_installed" | "ready" | "incomplete";
export interface AgentInstallStatus {
  state: AgentInstallState;
  /** Plain words: what is missing and what to do. Null when every program is found. */
  line: string | null;
  /** Always null: Home installs nothing; an admin installs the coding component with the Stack. Kept so screens that read it keep working. */
  action: null;
  workers: { worker: AgentPart; name: string; installed: boolean }[];
  root: string;
  description: string;
}

export interface AgentLookupDeps {
  /** The folder to look in (default: partFolderFor). */
  root?: string;
  /** The PATH to look on (default: this process's). */
  path?: string;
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

export type AgentProgram = "claude" | "codex" | "srt" | "gitleaks";
/** The one answer to "where is the claude, codex, srt or gitleaks program": this hub's own folder first, then (gitleaks) MAIPAI_GITLEAKS_BIN, then the PATH the
 * caller gives (a program the person installed themselves). A fresh hub with nothing on PATH still finds the Stack's. Null when it is nowhere. */
export function agentProgramPath(program: AgentProgram, opts: { root?: string; path?: string } = {}): string | null {
  const part: AgentPart = program === "claude" ? "claude-code" : program === "srt" ? "fence" : program;
  const root = opts.root ?? partFolderFor(part);
  // The same order the scanner has always used: a path the operator names wins, unchecked.
  if (program === "gitleaks" && process.env.MAIPAI_GITLEAKS_BIN) return process.env.MAIPAI_GITLEAKS_BIN;
  if (program === "gitleaks" && existsSync(gitleaksBin(root))) return gitleaksBin(root);
  const bundled = programPaths(root, part).find((candidate) => existsSync(candidate));
  if (bundled) return bundled;
  const shim = join(root, "node_modules", ".bin", program);
  if (program !== "gitleaks" && existsSync(shim)) return shim;
  return Bun.which(program, { PATH: opts.path ?? process.env.PATH ?? "" } as never);
}

const DESCRIPTION = "Optional. Lets Codex and Claude Code work inside Home's Code app, using your own ChatGPT or Claude sign-in, fenced to their own folders. It comes with the coding component, which an admin installs with the Stack; Home does not download it.";

/** Reads what is on disk. Never changes anything, writes nothing, raises nothing. The Stack serves no state for the coding component's outside-agent programs yet
 * (its part list has no such part), so this is a lookup of where each program is; when the Stack serves one, read its state and install_block here instead. */
export function agentInstallStatus(deps: AgentLookupDeps = {}): AgentInstallStatus {
  const probe: Record<AgentPart, AgentProgram> = { codex: "codex", "claude-code": "claude", fence: "srt", gitleaks: "gitleaks" };
  const workers = PARTS.map((part) => {
    const found = agentProgramPath(probe[part], { root: deps.root ?? partFolderFor(part), ...(deps.path !== undefined ? { path: deps.path } : {}) });
    // An adapter is found by its launcher; its program and the adapter must both be there.
    const adapterOk = part === "codex" || part === "claude-code" ? existsSync(join(deps.root ?? partFolderFor(part), "node_modules", ".bin", ACP_ADAPTERS[part].bin)) : true;
    return { worker: part, name: NAMES[part], installed: found !== null && adapterOk };
  });
  const base = { workers, root: deps.root ?? partFolderFor("codex"), description: DESCRIPTION, action: null } as const;
  if (workers.every((w) => !w.installed)) return { ...base, state: "not_installed", line: "The coding component is not installed on this home yet, so Codex and Claude Code are off. Ask an admin to install the coding component with the Stack, then check again." };
  const missing = workers.filter((w) => !w.installed).map((w) => w.name);
  if (missing.length) return { ...base, state: "incomplete", line: `The coding component is incomplete here: the ${missing.join(" and the ")} ${missing.length === 1 ? "is" : "are"} missing. Ask an admin to repair the coding component with the Stack.` };
  return { ...base, state: "ready", line: null };
}
