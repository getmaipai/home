// Where the outside coding programs are. The Stack installs the coding component (adapters, the programs they bring, the fence tool, the secret scanner) and
// owns what it is called and which packages it holds; Home installs nothing and keeps no part list. This module is the ONE lookup the login probe, the sign-in
// start and the secret scanner use to find a program by the name Home runs it under, plus the one readiness answer `codingProgramsMissing()` that lib/codeReady.ts
// shows. Adapter launchers are checked by `acpInstalled` (lib/codingAcp.ts), which is the check session start makes too.
// The Studio's dev setup keeps working: MAIPAI_ACP_DIR names the folder, MAIPAI_GITLEAKS_BIN (when the file exists) or a program on PATH is used as it is.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ACP_WORKERS, CODING_COMPONENT_MISSING_LINE, acpInstalled, acpRoot } from "@/lib/codingAcp";
import { GITLEAKS_MISSING_LINE } from "@/lib/codingGitleaks";

/** The ONE place that says which folder the Stack's programs are in. Today it is the ACP folder (`<data dir>/acp`, or MAIPAI_ACP_DIR) in the npm layout
 * (`node_modules/.bin/<program>`, `bin/<program>`); when the Stack lays them out differently, only this function changes. */
export function codingProgramsFolder(env: NodeJS.ProcessEnv = process.env): string { return acpRoot(env); }

/** A program Home runs by name: the login probe and sign-in start run `claude` and `codex`, the secret check runs `gitleaks`, the fence runs `srt`. */
export type CodingProgram = "claude" | "codex" | "srt" | "gitleaks";
/** The one answer to "where is this program": the Stack's folder first, then (gitleaks) MAIPAI_GITLEAKS_BIN when that file exists, then the PATH the caller gives
 * (a program the person installed themselves). Null when it is nowhere. */
export function codingProgramPath(program: CodingProgram, opts: { root?: string; path?: string } = {}): string | null {
  const root = opts.root ?? codingProgramsFolder();
  for (const candidate of [join(root, "node_modules", ".bin", program), join(root, "bin", program)]) if (existsSync(candidate)) return candidate;
  const named = program === "gitleaks" ? process.env.MAIPAI_GITLEAKS_BIN : undefined;
  if (named && existsSync(named)) return named;
  return Bun.which(program, { PATH: opts.path ?? process.env.PATH ?? "" } as never);
}

/** The first thing missing from the coding component, as the one sentence to show, or null when the adapters' launchers and the secret scanner are all found. */
export function codingProgramsMissing(opts: { root?: string; path?: string } = {}): string | null {
  const root = opts.root ?? codingProgramsFolder();
  if (!ACP_WORKERS.every((worker) => acpInstalled(worker, root))) return CODING_COMPONENT_MISSING_LINE;
  if (codingProgramPath("gitleaks", opts) === null) return GITLEAKS_MISSING_LINE;
  return null;
}
