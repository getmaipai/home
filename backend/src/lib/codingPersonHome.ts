// P2-T3: each person's outside coding agents run with that person's own config home under the hub data dir. The hub operator's login
// (home-directory config, keychain, provider keys in the hub's environment) is never handed to any agent. Home never reads what is inside.
import { chmodSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { makeDir } from "@/lib/classFolders";

export type LoginProgram = "claude_code" | "codex";
const PERSON_ID = /^[A-Za-z0-9_-]{1,80}$/;
let rootOverride: string | null = null;
export function __setPersonHomeRootForTests(dir: string | null): void { rootOverride = dir; }
const root = (): string => rootOverride ?? join(dataDir, "coding-accounts");

/** The folder every person's config home lives under (read only to see who has connected before). */
export const personHomeRoot = (): string => root();
function ensure(dir: string): string { makeDir(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); return dir; }
function personDir(personId: string): string {
  if (!PERSON_ID.test(personId)) throw new Error("bad_person");
  ensure(root());
  return ensure(join(root(), personId));
}

/** The environment that points a launched agent at this person's own config home and nowhere else. Creates the folders (owner-only) when missing. */
export function personAgentEnv(personId: string): Record<string, string> {
  const base = personDir(personId);
  const home = ensure(join(base, "home"));
  return {
    HOME: home,
    XDG_CONFIG_HOME: ensure(join(home, ".config")), XDG_DATA_HOME: ensure(join(home, ".local", "share")), XDG_CACHE_HOME: ensure(join(home, ".cache")),
    CODEX_HOME: ensure(join(base, "codex")), CLAUDE_CONFIG_DIR: ensure(join(base, "claude")),
    // Temp files stay inside the person's own home: the hub's temp folder is outside the fence, so a fenced program's shell could not make its working files there.
    TMPDIR: ensure(join(home, "tmp")), CLAUDE_CODE_TMPDIR: join(home, "tmp"),
  };
}

/** Disconnect: removes only this person's folder for one program (their sign-in and history for it). Other people and the other program are untouched. */
export function disconnectPersonLogin(personId: string, program: LoginProgram): boolean {
  const dir = join(personDir(personId), program === "codex" ? "codex" : "claude");
  const had = existsSync(dir);
  rmSync(dir, { recursive: true, force: true });
  if (program === "claude_code") rmSync(join(personDir(personId), "home", ".claude"), { recursive: true, force: true });
  return had;
}

/** The one folder a person's sign-in and history for a program live in. */
export function personHomeFor(personId: string, worker: "codex" | "claude-code" | "claude_code" | "claude-api" | "local" | string): string {
  const env = personAgentEnv(personId);
  return worker === "codex" ? env.CODEX_HOME! : worker.startsWith("claude") ? env.CLAUDE_CONFIG_DIR! : env.HOME!;
}
