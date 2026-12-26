// The pinned agent is Pi (docs: protocol 2). One Pi process per round, in `--mode json`, inside the sandbox: it prints one JSON line per event and exits.
// Pi has no permission system of its own; the pinned code agent's guard and approval extensions block an edit or command that Home has not granted,
// and say so in the tool result. The hub reads that, asks the person, and sends the next round with the grant (backend/src/lib/codingPi.ts).
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { piArgv, PI_EXTENSION } from "../../backend/src/lib/codingPiLaunch";

/** A folder that brings its own agent settings could change how the agent runs, so no session starts in it. */
export const hasAgentConfig = (folder: string): boolean => [".pi"].some((name) => existsSync(join(folder, name)));

/** The names the hub may set. Everything else it sends is dropped, and the places Pi keeps its files, the path and the network are this helper's alone. */
export const HUB_ENV = /^(PI_TOOLS|MAIPAI_SUBAGENT_MAX|MAIPAI_KEY|MAIPAI_CODING_TIER|MAIPAI_CONTEXT_TOKENS|MAIPAI_MAX_OUTPUT_TOKENS|MAIPAI_APPROVAL|MAIPAI_COMMAND_TIMEOUT|MAIPAI_GUARD_ALLOW_COMMIT|MAIPAI_SYSTEM_PROMPT|MAIPAI_MODELS_JSON)$/;

export function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

export interface PiRun { env: Record<string, string>; argv: string[] }
/** What one Pi round runs with. `door` is the helper's loopback port to the hub's gateway: the models file and the gateway variable point there, never at the hub's address. */
export function piRun(input: { agent: string; extensions: string; scratch: string; hubEnv: unknown; message: string; continued: boolean; door: number; base: Record<string, string> }): PiRun {
  const given = input.hubEnv && typeof input.hubEnv === "object" ? Object.entries(input.hubEnv as Record<string, unknown>).filter(([k, v]) => HUB_ENV.test(k) && typeof v === "string") as [string, string][] : [];
  const env: Record<string, string> = { ...input.base, ...Object.fromEntries(given) };
  const config = join(input.scratch, "config", "pi");
  const history = join(input.scratch, "state", "pi-history");
  // Pi's settings folder is writable by the sandboxed agent: nothing one round leaves there is read by the next. History lives apart, in `history`.
  rmSync(config, { recursive: true, force: true });
  mkdirSync(config, { recursive: true, mode: 0o700 });
  mkdirSync(history, { recursive: true, mode: 0o700 });
  env.PI_CODING_AGENT_DIR = config; env.PI_SESSION_DIR = history;
  env.PI_OFFLINE = "1"; env.PI_TELEMETRY = "0"; env.PI_SKIP_VERSION_CHECK = "1"; env.DO_NOT_TRACK = "1";
  // Models: the hub's file with the address swapped for the door. A path that is not the gateway's is refused by the hub's own routes, so only the origin changes.
  const models = JSON.parse(env.MAIPAI_MODELS_JSON ?? "{}") as { providers?: Record<string, { baseUrl?: string }> };
  for (const one of Object.values(models.providers ?? {})) if (one.baseUrl) one.baseUrl = `http://127.0.0.1:${input.door}${new URL(one.baseUrl).pathname}`;
  writeFileSync(join(config, "models.json"), JSON.stringify(models), { mode: 0o600 });
  delete env.MAIPAI_MODELS_JSON;
  env.MAIPAI_GATEWAY_URL = `http://127.0.0.1:${input.door}/code/v1`;
  const tools = env.PI_TOOLS ?? "";
  const codingTools = join(config, "coding-tools.mjs");
  writeFileSync(codingTools, PI_EXTENSION, { mode: 0o600 });
  const ext = (name: string) => join(input.extensions, name);
  const argv = [input.agent, ...piArgv({ extensions: [ext("guards.mjs"), ext("approval.mjs"), ext("subagent.mjs")], codingTools, ...(tools.split(",").includes("todo") ? { todo: ext("todo.mjs") } : {}), sessionDir: history, continued: input.continued, tools, systemPrompt: env.MAIPAI_SYSTEM_PROMPT ?? "", message: input.message })];
  return { env, argv };
}
