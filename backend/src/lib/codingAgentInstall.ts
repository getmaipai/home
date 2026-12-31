// Where the Stack's coding programs are. The Stack installs the coding component (adapters, the programs they bring, the fence tool, the secret scanner) and owns what
// it is called; Home installs nothing and keeps no part list. This is the ONE lookup the login probe, the sign-in start and the secret scanner use to find an executable
// by the name its caller runs it under. Adapter launchers are checked by `acpInstalled` (lib/codingAcp.ts), the check session start makes too.
// The Studio's dev setup keeps working: MAIPAI_ACP_DIR names the folder, a caller's own override (when that file exists) wins, and a program on PATH is used as it is.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { acpRoot } from "@/lib/codingAcp";
import { stackGitleaksPath } from "@/lib/stackCodingTools";
import { dataDir } from "@/lib/paths";

/** The ONE place that says which folder the Stack's programs are in. Today it is the ACP folder (`<data dir>/acp`, or MAIPAI_ACP_DIR) in the npm layout
 * (`node_modules/.bin/<name>`, `bin/<name>`); when the Stack lays programs out differently, only this function and the two paths below change. */
export function codingProgramsFolder(env: NodeJS.ProcessEnv = process.env): string { return acpRoot(env); }

/** The `claude` program that comes inside the agent SDK the Claude adapter installs. It is not linked into `.bin`, so the lookup names it. */
const bundledClaude = (root: string): string[] => [`${process.platform}-${process.arch}`, ...(process.platform === "linux" ? [`${process.platform}-${process.arch}-musl`] : [])]
  .map((target) => join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${target}`, "claude"));
const inFolder = (root: string, name: string): string[] => [join(root, "node_modules", ".bin", name), join(root, "bin", name), ...(name === "claude" ? bundledClaude(root) : [])];

/** Where an executable is, by the name the caller runs it under. Order: the caller's own `override` when that file exists, then the Stack's folder, then Home's own folder,
 * then (for gitleaks) the Stack's `current` link, then the PATH the caller gives (a program the person installed themselves). Null when it is nowhere. */
export function codingProgramPath(name: string, opts: { root?: string; path?: string; override?: string | undefined } = {}): string | null {
  if (opts.override && existsSync(opts.override)) return opts.override;
  const root = opts.root ?? codingProgramsFolder();
  for (const candidate of inFolder(root, name)) if (existsSync(candidate)) return candidate;
  // The two fallbacks below only apply when the caller did not pin a root: they are Home's and the Stack's other homes for the same program.
  if (!opts.root) {
    for (const candidate of inFolder(join(dataDir, "acp"), name)) if (existsSync(candidate)) return candidate;
    if (name === "gitleaks") { const onStack = stackGitleaksPath(); if (onStack) return onStack; }
  }
  return Bun.which(name, { PATH: opts.path ?? process.env.PATH ?? "" } as never);
}
