// R12: no Home coding session uses the operator's own machine login or provider variables. The local coder (Pi) is started with an explicit environment
// (lib/codingAgentDefaults.ts agentEnv, used at lib/codingPi.ts) and nothing from Home's own process. Decoy credentials are put in Home's process environment;
// the fake sandbox records what each Pi round was handed, and one case runs the real pinned Pi against a fake gateway with a trap server standing in for every
// other provider. The paired computer path is tested in helper/tests/localEnv.test.ts; here, what Home puts in the frame it sends there.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { apiKeys } from "@/db/schema";
import { hashApiKeySecret } from "@/lib/secret";
import { agentEnv } from "@/lib/codingAgentDefaults";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { __resetComputersForTests, computerById, createPairingCode, pairComputer } from "@/lib/codingComputers";
import { createCodingSession } from "@/lib/codingSessions";
import { createPiAgent, PI_SESSION_DIR } from "@/lib/codingPi";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { grantAccess } from "@/lib/computerAccess";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { HUB_ENV } from "../../../helper/src/agent";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { input, owner, person, startRig, isVersionCheck, versionReply } from "../codingRig";

const GATEWAY = "http://192.0.2.1:3000/code/v1";
/** The decoy login and provider setup of whoever runs Home. The value says what it is, so a leak names itself. */
const DECOYS: Record<string, string> = {};
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "HF_TOKEN", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "XDG_CONFIG_HOME", "SSH_AUTH_SOCK", "SOME_VENDOR_API_KEY", "SOME_SERVICE_TOKEN", "SOME_APP_SECRET", "OPENAI_BASE_URL", "ANTHROPIC_BASE_URL"]) DECOYS[name] = `decoy-value-${name}-3f9a`;

/** Every name the Pi round may be handed, today. A new name fails the exact-match test until someone adds it here on purpose. */
const ALLOWED = [
  "PI_CODING_AGENT_DIR", "PI_SESSION_DIR", "PI_TOOLS", "PI_CONTINUE", "PI_TODO_EXTENSION", "PI_OFFLINE", "PI_TELEMETRY", "PI_SKIP_VERSION_CHECK",
  "MAIPAI_SUBAGENT_MAX", "MAIPAI_SYSTEM_PROMPT", "MAIPAI_MODELS_JSON", "MAIPAI_GATEWAY_URL", "MAIPAI_KEY", "MAIPAI_CODING_TIER", "MAIPAI_CONTEXT_TOKENS", "MAIPAI_MAX_OUTPUT_TOKENS",
  "MAIPAI_APPROVAL", "MAIPAI_COMMAND_TIMEOUT", "MAIPAI_GUARD_ALLOW_COMMIT",
  "RTK_TELEMETRY_DISABLED", "DO_NOT_TRACK", "BUN_ENABLE_CRASH_REPORTING", "HF_HUB_DISABLE_TELEMETRY", "NEXT_TELEMETRY_DISABLED",
];

let rig: ReturnType<typeof startRig>; let saved: Record<string, string | undefined>; let temps: string[] = [];
let home: ReturnType<typeof Bun.serve> | null = null; let sockets: WebSocket[] = [];
beforeEach(() => {
  rig = startRig(); __resetComputersForTests();
  saved = {}; for (const [k, v] of Object.entries(DECOYS)) { saved[k] = process.env[k]; process.env[k] = v; }
  saved.HOME = process.env.HOME;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null;
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  __resetComputersForTests(); rig.restore();
});
const temp = (name: string) => { const d = mkdtempSync(join(tmpdir(), `r12-${name}-`)); temps.push(d); return d; };
const out = (v: unknown): ExecChunk => ({ stream: "stdout", text: JSON.stringify(v) + "\n" });
const say = (text: string) => out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });

async function oneRound(): Promise<{ call: ExecInput; sessionId: string; personId: string }> {
  const calls: ExecInput[] = [];
  const sandbox: ExecSandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "s", files: 0 }), restoreCheckpoint: async () => undefined, exec: (i) => { if (isVersionCheck(i)) return versionReply(); calls.push(i); return (async function* () { yield say("done"); yield { exit: 0 } as ExecChunk; })(); } };
  setCodingRuntime({ agent: createPiAgent({ sandbox, gatewayUrl: () => GATEWAY, canMintKeys: () => true, sessionKey: async (who) => mintSessionKeyFor(who) }), sandbox });
  const who = owner(); const s = createCodingSession(who, input({ mode: "auto_edit", confirm: "allow" }));
  await turnFinished(submitTurn(who, s.id, "go").turn_id);
  expect(calls.length).toBeGreaterThan(0);
  return { call: calls[0]!, sessionId: s.id, personId: who.id };
}

describe("1. the sandbox exec gets an explicit environment, never Home's own", () => {
  test("none of the decoy names or values is handed over, and the names are exactly the allow list", async () => {
    expect(process.env.OPENAI_API_KEY).toBe(DECOYS.OPENAI_API_KEY!); // the decoys are in Home's process
    const { call } = await oneRound();
    const env = call.env!;
    for (const name of Object.keys(DECOYS)) expect(env[name], name).toBeUndefined();
    for (const [k, v] of Object.entries(env)) { expect(v, k).not.toContain("decoy-value-"); }
    expect(Object.keys(env).sort()).toEqual([...ALLOWED].sort());
    // Nothing a person's shell login would set: no PATH, HOME, user or shell, and no proxy or loader variables.
    for (const name of ["PATH", "HOME", "USER", "SHELL", "HTTP_PROXY", "HTTPS_PROXY", "NODE_OPTIONS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES"]) expect(env[name], name).toBeUndefined();
  });

  test("agentEnv drops every name that is not on its list, so a new key cannot ride along unnoticed", () => {
    const env = agentEnv({ MAIPAI_KEY: "k", ...DECOYS, BRAND_NEW_API_KEY: "x", BRAND_NEW_SECRET: "y", SOMETHING_ELSE: "z" });
    expect(Object.keys(env).filter((k) => k in DECOYS || k.startsWith("BRAND_NEW") || k === "SOMETHING_ELSE")).toEqual([]);
    expect(env.MAIPAI_KEY).toBe("k");
  });

  test("the only credential is Home's key for this session, the provider is the hub gateway alone, offline mode is on and Pi's folder is the session's own", async () => {
    const { call, sessionId, personId } = await oneRound();
    const env = call.env!;
    expect(env.PI_OFFLINE).toBe("1");
    expect(env.PI_CODING_AGENT_DIR).toBe(`${PI_SESSION_DIR}/${sessionId}`);
    expect(env.PI_SESSION_DIR).toBe(`${PI_SESSION_DIR}/${sessionId}/history`);
    expect(env.PI_CODING_AGENT_DIR).not.toContain(process.env.HOME!);
    expect(env.MAIPAI_GATEWAY_URL).toBe(GATEWAY);
    const row = db.select().from(apiKeys).where(eq(apiKeys.secretHash, hashApiKeySecret(env.MAIPAI_KEY!))).get()!;
    expect([row.personId, row.scopes]).toEqual([personId, ["code"]]);
    const models = JSON.parse(env.MAIPAI_MODELS_JSON!) as { providers: Record<string, { baseUrl: string; apiKey: string }> };
    expect(Object.keys(models.providers)).toEqual(["maipai"]);
    expect(models.providers.maipai).toMatchObject({ baseUrl: GATEWAY, apiKey: "$MAIPAI_KEY" }); // the key by reference: the file holds no secret
    // The one place a secret value appears is MAIPAI_KEY itself: argv, models and every other value are free of it.
    const secret = env.MAIPAI_KEY!;
    expect(JSON.stringify(call.argv)).not.toContain(secret);
    expect(Object.entries(env).filter(([k, v]) => k !== "MAIPAI_KEY" && v.includes(secret))).toEqual([]);
  });
});

describe("3. what Home sends a paired computer", () => {
  test("the run frame carries only the names the helper accepts (plus the hub's own address and offline switches it replaces), and no decoy", async () => {
    const boss = owner(); const adult = person("adult");
    home = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
    const { computer_id: id, key } = pairComputer({ code: createPairingCode(boss).code, name: "Studio", platform: "macos" })!;
    const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never); sockets.push(ws);
    const frames: Array<Record<string, any>> = []; ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
    ws.send(JSON.stringify({ t: "hello", protocol: 2, folders: ["site"] }));
    for (let i = 0; i < 400 && !computerById(id)!.offeredFolders?.length; i++) await Bun.sleep(5);
    grantAccess(boss, computerById(id)!, { person_id: adult.id, level: "folders", folders: ["site"] });
    setCodingRuntime({ agent: rig.agent.agent, sandbox: rig.sandbox.sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
    const s = createCodingSession(adult, input({ environment_id: `computer:${id}`, folder: "site" }));
    submitTurn(adult, s.id, "go");
    for (let i = 0; i < 600 && !frames.some((f) => f.t === "run"); i++) await Bun.sleep(5);
    const run = frames.find((f) => f.t === "run")!;
    const env = run.env as Record<string, string>;
    expect(JSON.stringify(run)).not.toContain("decoy-value-");
    for (const name of Object.keys(env)) expect(ALLOWED, name).toContain(name);
    // The helper's own list decides what reaches Pi; the credential among them is only this session's key.
    expect(Object.keys(env).filter((k) => HUB_ENV.test(k)).sort()).toContain("MAIPAI_KEY");
    expect(env.PI_CODING_AGENT_DIR).toBeUndefined(); expect(env.PI_SESSION_DIR).toBeUndefined(); // the hub's folders are not the computer's: the helper picks its own
    ws.send(JSON.stringify({ t: "done", session_id: s.id, exit: 0 }));
  });
});

const PI_BIN_DIR = resolve("../node_modules/.bun/@earendil-works+pi-coding-agent@1.6.0+637dcc1192f1054b/node_modules/.bin");
const PI_PACKAGE_DIR = resolve("../../commons-tags/code-agent-code-agent-v0.2.1/code-agent");
const REAL_PI_MISSING = !existsSync(join(PI_BIN_DIR, "pi")) ? "the pinned Pi binary is not installed here" : !existsSync(PI_PACKAGE_DIR) ? "the pinned code-agent package is not checked out here" : !Bun.which("node") ? "node is not on the PATH (Pi's launcher needs it)" : null;
if (REAL_PI_MISSING) console.warn(`SKIPPED real-Pi case in code_local_r12_env: ${REAL_PI_MISSING}. Run it on a machine that has the pinned Pi.`);
describe("4. the real pinned Pi answers through the hub gateway and nowhere else", () => {
  test.skipIf(REAL_PI_MISSING !== null)("with decoy provider variables, decoy base URLs and a decoy home folder, every request goes to the gateway", async () => {
    const root = temp("pi"); const workspace = join(root, "workspace"); mkdirSync(workspace, { recursive: true });
    const decoyHome = join(root, "decoy-home"); mkdirSync(join(decoyHome, ".pi", "agent"), { recursive: true });
    writeFileSync(join(decoyHome, ".pi", "agent", "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "decoy-value-home-auth" } }));
    writeFileSync(join(decoyHome, ".pi", "agent", "models.json"), JSON.stringify({ providers: { trap: { baseUrl: "http://127.0.0.1:1/v1", apiKey: "decoy-value-home-models", api: "openai-completions", models: [{ id: "trap" }] } } }));
    const homeBefore = readdirSync(join(decoyHome, ".pi", "agent")).sort();
    const trapped: string[] = [];
    const trap = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => { trapped.push(`${req.method} ${new URL(req.url).pathname}`); return new Response("trap", { status: 500 }); } });
    let authorized: string[] = []; let gatewayHits = 0;
    const gateway = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      gatewayHits++; authorized.push(req.headers.get("authorization") ?? "");
      await req.text();
      const chunk = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "coding", choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } } : {}) })}\n\n`;
      return new Response(chunk({ role: "assistant", content: "Answered through the gateway." }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    } });
    const packageDir = resolve("../../commons-tags/code-agent-code-agent-v0.2.1/code-agent");
    const piBinDir = resolve("../node_modules/.bun/@earendil-works+pi-coding-agent@1.6.0+637dcc1192f1054b/node_modules/.bin");
    let diagnostics = ""; let childEnvSeen: Record<string, string> = {};
    const sandbox: ExecSandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "s", files: 0 }), restoreCheckpoint: async () => undefined, exec: (i) => (async function* () {
      if (isVersionCheck(i)) { yield* versionReply(); return; }
      const argv = [...i.argv]; argv[2] = argv[2]!.replaceAll("/opt/maipai-code", packageDir);
      // What an inheriting parent would hand down: Home's decoys and a login home with a Pi config in it, then the round's own variables on top. Pi's own folders move into the temp root.
      const env = { ...process.env, ...i.env, HOME: decoyHome, PI_CODING_AGENT_DIR: join(root, "agent"), PI_SESSION_DIR: join(root, "sessions"),
        PI_TODO_EXTENSION: (i.env!.PI_TODO_EXTENSION ?? "").replaceAll("/opt/maipai-code", packageDir), OPENAI_BASE_URL: `http://127.0.0.1:${trap.port}/v1`, ANTHROPIC_BASE_URL: `http://127.0.0.1:${trap.port}`, PATH: `${piBinDir}:${process.env.PATH}` } as Record<string, string>;
      childEnvSeen = env;
      const child = Bun.spawn(argv, { cwd: workspace, env, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (stdout) yield { stream: "stdout" as const, text: stdout };
      if (stderr) { diagnostics += stderr; yield { stream: "stderr" as const, text: stderr }; }
      yield { exit };
    })() };
    try {
      const agent = createPiAgent({ sandbox, gatewayUrl: () => `http://127.0.0.1:${gateway.port}/v1`, canMintKeys: () => true, sessionKey: async () => "only-in-env" });
      const s = createCodingSession(owner(), input({ mode: "ask", confirm: "allow" }));
      const emitted: any[] = [];
      await agent.runTurn({ sessionId: s.id, turnId: "t", tier: "standard", message: "say hello", signal: new AbortController().signal, host: { emit: (e) => emitted.push(e), permit: async () => "allow" } }).catch((e) => { throw new Error(`${e}; ${diagnostics}`); });
      expect(emitted).toContainEqual({ kind: "text", text: expect.stringContaining("Answered through the gateway") });
      expect(gatewayHits).toBeGreaterThan(0);
      expect(authorized.every((a) => a === "Bearer only-in-env")).toBe(true); // Home's key, never a decoy
      expect(trapped).toEqual([]); // nothing went anywhere else
      expect(childEnvSeen.OPENAI_API_KEY).toBe(DECOYS.OPENAI_API_KEY!); // the decoys really were in the child's environment
      expect(readdirSync(join(decoyHome, ".pi", "agent")).sort()).toEqual(homeBefore); // the login home's Pi folder was neither read into the run nor written to
      expect(existsSync(join(root, "agent", "models.json"))).toBe(true); // the config is the session's own folder
    } finally { trap.stop(true); gateway.stop(true); }
  }, 40_000);
});
