// CODING-PARITY-01: the safe defaults the local coding agent was measured with, for every install (fresh-install parity, 2026-12-04).
// They were found on one machine's harness (hung test commands ate 1,500 s of a run; a lockfile or a bun-added "workspaces" key broke a
// later pnpm install; a bundled tool phoned home). Nothing here names a machine, a path or a household. The product's agent runs in a
// sandbox container with no host files, so the host-side profile the harness used is not copied: its two real lessons (a session key
// visible in process arguments, any port the caller asks for) are Stack work (stack#16, stack#17), and the env rule below keeps the
// product from ever sending more than it means to.
import type { ExecChunk } from "@/lib/codingSandbox";

/** One command the agent runs may take at most this long (seconds). The default OpenCode applies is none for a stuck test run. */
export const AGENT_COMMAND_TIMEOUT_SECONDS = 300;
/** The most context (tokens) a session plans for, even when the engine's window is larger; measured: past this the agent slows and loops. */
export const AGENT_CONTEXT_TOKENS = 120_000;
/** The most the agent writes in one reply (tokens). */
export const AGENT_MAX_OUTPUT_TOKENS = 16_384;

/** The window the agent is told about: the smaller of the cap and the engine's own window (null: the engine did not say). */
export function agentContextTokens(engineWindow: number | null, cap = AGENT_CONTEXT_TOKENS): number {
  return engineWindow !== null && engineWindow > 0 ? Math.min(cap, engineWindow) : cap;
}

/** Switches that keep bundled tools from phoning home. Set on every agent command, never left to the tool's default. */
export const TELEMETRY_OFF_ENV: Readonly<Record<string, string>> = Object.freeze({
  RTK_TELEMETRY_DISABLED: "1",
  DO_NOT_TRACK: "1",
  BUN_ENABLE_CRASH_REPORTING: "0",
  HF_HUB_DISABLE_TELEMETRY: "1",
  NEXT_TELEMETRY_DISABLED: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  PI_TELEMETRY: "0",
});

/** The environment one agent command may carry. `carry` is what the caller means to send (it can hold a key, so it is passed as is and only
 * named variables are allowed); every other name is dropped. The telemetry switches and the command time cap are always added and win. */
const CARRY_ALLOWED = /^(OPENCODE_CONFIG_CONTENT|XDG_CONFIG_HOME|PATH|HOME|LANG|TERM|TZ|TMPDIR|CI|LC_[A-Z_]+|PI_CODING_AGENT_DIR|PI_SESSION_DIR|PI_TOOLS|PI_CONTINUE|PI_TODO_EXTENSION|PI_OFFLINE|PI_SKIP_VERSION_CHECK|MAIPAI_SUBAGENT_MAX|MAIPAI_GATEWAY_URL|MAIPAI_KEY|MAIPAI_CODING_TIER|MAIPAI_CONTEXT_TOKENS|MAIPAI_MAX_OUTPUT_TOKENS|MAIPAI_APPROVAL|MAIPAI_COMMAND_TIMEOUT|MAIPAI_GUARD_ALLOW_COMMIT|MAIPAI_SYSTEM_PROMPT|MAIPAI_MODELS_JSON)$/;
export function agentEnv(carry: Record<string, string>, timeoutSeconds = AGENT_COMMAND_TIMEOUT_SECONDS): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(carry)) if (CARRY_ALLOWED.test(k)) out[k] = v;
  Object.assign(out, TELEMETRY_OFF_ENV);
  out.OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS = String(Math.max(1, Math.round(timeoutSeconds)) * 1000);
  return out;
}

// A package manager, not the person's change, wrote these. A lockfile that changed while no dependency manifest did is an install side
// effect and goes back to HEAD; a package.json whose only difference is a top-level "workspaces" key (bun adds it when it imports a pnpm
// workspace, which later broke the pnpm install) goes back too. A lockfile next to a changed manifest is a real dependency change and stays.
export const LOCKFILES = ["bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json"] as const;
const MANIFESTS = ["package.json", "Cargo.toml", "go.mod", "pyproject.toml", "requirements.txt", "Gemfile"];

/** The decision, pure, over the repository's changed paths. `workspacesOnly` lists package.json paths whose only change is the workspaces key. */
export function installArtifactsToRevert(changed: string[], workspacesOnly: string[] = []): string[] {
  const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  const realManifest = changed.some((p) => MANIFESTS.includes(base(p)) && !workspacesOnly.includes(p));
  const out = workspacesOnly.filter((p) => changed.includes(p));
  for (const p of changed) if ((LOCKFILES as readonly string[]).includes(base(p)) && !realManifest) out.push(p);
  return out;
}

// Runs inside the sandbox (never git on the host: the repository's own config is the agent's). Prints one path per line to revert, prefixed
// "L " for a lockfile or "W " for a workspaces-only package.json, then the caller decides with installArtifactsToRevert and restores them.
const LIST_SCRIPT = [
  "git diff --name-only HEAD 2>/dev/null",
  "git diff --name-only HEAD 2>/dev/null | grep -E '(^|/)package\\.json$' | while IFS= read -r f; do",
  "  a=$(git show \"HEAD:$f\" 2>/dev/null | bun -e 'const j=JSON.parse(await Bun.stdin.text());delete j.workspaces;console.log(JSON.stringify(j))' 2>/dev/null) || continue",
  "  b=$(bun -e 'const j=await Bun.file(process.argv[1]).json();delete j.workspaces;console.log(JSON.stringify(j))' \"$f\" 2>/dev/null) || continue",
  "  [ \"$a\" = \"$b\" ] && echo \"W $f\"",
  "done",
].join("\n");

type ExecFn = (input: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }) => AsyncIterable<ExecChunk>;
async function run(exec: ExecFn, sessionId: string, script: string, signal: AbortSignal): Promise<{ out: string; exit: number | null }> {
  let out = ""; let exit: number | null = null;
  for await (const c of exec({ sessionId, argv: ["sh", "-c", script], cwd: "/workspace", signal })) { if ("exit" in c) exit = c.exit; else if (c.stream === "stdout") out += c.text; }
  return { out, exit };
}

/** After a turn: put package-manager side effects back to HEAD. Returns the paths restored; never throws (a sandbox that cannot say changes nothing). */
export async function revertInstallArtifacts(exec: ExecFn | undefined, sessionId: string, timeoutMs = 20_000): Promise<string[]> {
  if (!exec) return [];
  const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), timeoutMs); timer.unref?.();
  try {
    const listed = await run(exec, sessionId, LIST_SCRIPT, abort.signal);
    if (listed.exit !== 0) return [];
    const lines = listed.out.split("\n").map((l) => l.trim()).filter(Boolean);
    const workspacesOnly = lines.filter((l) => l.startsWith("W ")).map((l) => l.slice(2));
    const changed = lines.filter((l) => !l.startsWith("W "));
    const revert = installArtifactsToRevert(changed, workspacesOnly);
    if (!revert.length) return [];
    const quoted = revert.map((p) => `'${p.replace(/'/g, "'\\''")}'`).join(" ");
    const done = await run(exec, sessionId, `git checkout HEAD -- ${quoted}`, abort.signal);
    return done.exit === 0 ? revert : [];
  } catch { return []; } finally { clearTimeout(timer); }
}

/** The prompt as the agent's command line gets it. A message that starts with "@" (or the full-width "＠") is read as a file to attach, and one that
 * starts with "-" as an option, so a person's plain message crashed the run at step 0 on the measured harness. A leading label keeps it a message. */
export function guardPrompt(message: string): string {
  return /^[@＠-]/.test(message.trimStart()) ? `Task: ${message}` : message;
}
