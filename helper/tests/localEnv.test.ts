// R12 (paired computer path): Pi on a person's own computer never inherits the computer owner's login or provider variables. The helper builds the agent's
// environment from nothing (src/helper.ts `base`) plus the hub's allowed names (src/agent.ts HUB_ENV), and gives Pi a per-run config folder. The Home process
// and the hub's run frame are seeded with decoy credentials here; the fake agent (tests/fakeAgent.ts) records the environment it actually started with.
import { afterAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomUUID, createHash, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { allowFolder } from "../src/folders";
import { openState } from "../src/state";
import { keychain } from "../src/keychain";
import { piRun, HUB_ENV } from "../src/agent";
import { createHelper } from "../src/helper";
import { pair } from "../src/hub";
import { installAgent, type ReleaseEnvelope } from "../src/update";

const temps: string[] = [];
const temp = (name: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `mph-env-${name}-`))); temps.push(d); return d; };
const keys = keychain(`com.maipai.helper.test-${randomUUID()}`);
afterAll(async () => { await keys.remove(); for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const rootPair = generateKeyPairSync("ed25519");
const rootPem = rootPair.publicKey.export({ type: "spki", format: "pem" }) as string;
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
const BODY: Record<string, string> = { "guards.mjs": "// guards", "approval.mjs": "// approval", "subagent.mjs": "// subagent" };

/** The names a decoy login or provider setup would put in the environment. Each value says where it came from, so a leak names itself. */
const DECOY_NAMES = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "HF_TOKEN", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "XDG_CONFIG_HOME", "SSH_AUTH_SOCK", "HOME", "NODE_OPTIONS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "SOME_VENDOR_API_KEY", "SOME_SERVICE_TOKEN", "SOME_APP_SECRET", "PI_CODING_AGENT_DIR"];
const decoyFor = (name: string, home: string) => (name === "HOME" || name.endsWith("_HOME") || name.endsWith("_DIR") || name === "XDG_CONFIG_HOME") ? join(home, `decoy-${name}`) : `decoy-value-${name}-3f9a`;

/** Every name the agent may see on a paired computer. A new one fails the test until it is added here on purpose. PWD, SHLVL and `_` are the agent's own runtime's. */
const ALLOWED = [
  "PATH", "HOME", "TMPDIR", "LANG", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "PI_CODING_AGENT_DIR", "PI_SESSION_DIR", "PI_OFFLINE", "PI_TELEMETRY", "PI_SKIP_VERSION_CHECK",
  "DO_NOT_TRACK", "MAIPAI_GATEWAY_URL", "MAIPAI_KEY", "PI_TOOLS", "MAIPAI_APPROVAL",
];
const RUNTIME = new Set(["PWD", "OLDPWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING", "LC_CTYPE"]);

function setup() {
  const state = openState(temp("state")); const project = temp("project");
  allowFolder(state, project, "proj");
  return { state, project };
}
const AGENT = join(temp("bin"), "fake-agent");
{
  const built = Bun.spawnSync([process.execPath, "build", "--compile", join(import.meta.dir, "fakeAgent.ts"), "--outfile", AGENT], { stdout: "ignore", stderr: "pipe" });
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
}
function installed(state: ReturnType<typeof openState>) {
  const bytes = readFileSync(AGENT); const file = join(temp("dl"), "pi"); writeFileSync(file, bytes);
  const dir = temp("ext"); for (const [name, text] of Object.entries(BODY)) writeFileSync(join(dir, name), text);
  const hashes = Object.fromEntries(Object.entries(BODY).map(([name, text]) => [name, createHash("sha256").update(text).digest("hex")]));
  const signed = { type: "helper-release" as const, kind: "agent" as const, version: "1.0.0", expires: new Date(Date.now() + 86_400_000).toISOString(), length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), extensions: hashes };
  const envelope = { signed, signatures: [{ keyid: "test", sig: sign(null, Buffer.from(JSON.stringify(sorted(signed))), rootPair.privateKey).toString("base64") }] } as unknown as ReleaseEnvelope;
  installAgent(state, envelope, file, [rootPem], dir);
}
async function until(check: () => boolean, ms = 8000): Promise<void> { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(25); } }

describe("the helper starts Pi with a scrubbed environment (paired computer path)", () => {
  test("decoy login and provider variables in the helper's process and in the hub's frame never reach Pi; only the allow list does", async () => {
    const realHome = homedir();
    const decoyHome = temp("decoy-home");
    mkdirSync(join(decoyHome, ".pi", "agent"), { recursive: true });
    const { state, project } = setup(); installed(state);
    const frames: Record<string, unknown>[] = []; const sockets = new Set<{ send(d: string): unknown }>();
    const hub = Bun.serve({ port: 0, hostname: "127.0.0.1",
      fetch(req, srv) { const p = new URL(req.url).pathname; if (p === "/api/code/computers/pair") return Response.json({ computer_id: "c1", key: "mp_test_" + randomUUID() }); if (p === "/api/code/computers/channel") return srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 }); return new Response("gateway"); },
      websocket: { open: (ws) => { sockets.add(ws); }, close: (ws) => { sockets.delete(ws); }, message: (_ws, m) => { frames.push(JSON.parse(String(m))); } } });
    await pair({ state, keys, hub: `http://127.0.0.1:${hub.port}`, code: "ABCD1234", name: "test" });
    const saved: Record<string, string | undefined> = {};
    const seeded: Record<string, string> = {};
    for (const name of DECOY_NAMES) { seeded[name] = decoyFor(name, decoyHome); saved[name] = process.env[name]; }
    saved.PATH = process.env.PATH;
    try {
      Object.assign(process.env, seeded);
      const helper = createHelper({ state, keys, rootKeys: [rootPem] });
      await helper.start();
      await until(() => frames.some((f) => f.t === "hello"));
      // The hub's frame itself tries to set every decoy name too.
      const hubEnv = { ...seeded, MAIPAI_KEY: "session-key-1", PI_TOOLS: "read,bash", MAIPAI_APPROVAL: JSON.stringify({ mode: "ask", grants: [] }), MAIPAI_MODELS_JSON: JSON.stringify({ providers: { maipai: { baseUrl: "http://192.0.2.1:3000/code/v1", apiKey: "$MAIPAI_KEY", models: [{ id: "coding" }] } } }) };
      for (const s of sockets) s.send(JSON.stringify({ t: "run", session_id: randomUUID(), folder: "proj", level: "folders", message: "blocked", continue: false, engine: "pi", protocol: 2, env: hubEnv }));
      await until(() => frames.some((f) => f.t === "done"));
      const { env, argv } = JSON.parse(readFileSync(join(project, "argv.json"), "utf8")) as { env: Record<string, string>; argv: string[] };
      // 1. None of the decoy names carries a decoy value, and no value anywhere holds one.
      for (const [k, v] of Object.entries(env)) { expect(v, k).not.toContain("decoy-value-"); expect(v, k).not.toContain("decoy-"); }
      for (const name of DECOY_NAMES) if (!["HOME", "XDG_CONFIG_HOME", "PI_CODING_AGENT_DIR"].includes(name)) expect(env[name], name).toBeUndefined();
      // 2. The names it did get are exactly the allow list (plus the runtime's own); an unknown new name fails here.
      expect(Object.keys(env).filter((k) => !RUNTIME.has(k)).sort()).toEqual([...ALLOWED].sort());
      // 3. The login is not the owner's: home and config are inside the helper's own run folder, never the real home or the decoy one.
      const mine = join(state.dir, "run");
      for (const name of ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "TMPDIR", "PI_CODING_AGENT_DIR", "PI_SESSION_DIR"]) {
        expect(env[name], name).toContain(mine);
        expect(env[name], name).not.toContain(decoyHome);
        expect(env[name]!.startsWith(realHome) && !env[name]!.startsWith(mine) ? env[name] : "").toBe("");
      }
      expect(env.PI_OFFLINE).toBe("1"); expect(env.PI_TELEMETRY).toBe("0");
      expect(env.PATH).not.toContain(realHome);
      // 4. The only credential is Home's key for this run, and the only provider is the gateway door on this computer.
      expect(env.MAIPAI_KEY).toBe("session-key-1");
      const models = JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR!, "models.json"), "utf8")) as { providers: Record<string, { baseUrl: string; apiKey: string }> };
      expect(Object.keys(models.providers)).toEqual(["maipai"]);
      expect(models.providers.maipai!.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/code\/v1$/);
      expect(models.providers.maipai!.apiKey).toBe("$MAIPAI_KEY");
      expect(JSON.stringify([env, argv, models])).not.toContain("192.0.2.1");
      expect(argv.join(" ")).not.toContain(decoyHome);
      await helper.close();
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      hub.stop(true);
    }
  }, 40_000);

  test("piRun alone: a new name in the hub's frame is dropped, and the base environment is the caller's whole story", () => {
    const scratch = temp("scratch");
    const base = { PATH: "/usr/bin", HOME: join(scratch, "home") };
    const run = piRun({ agent: "/x/pi", extensions: "/x/ext", scratch, hubEnv: { MAIPAI_KEY: "k", BRAND_NEW_API_KEY: "leak", ANTHROPIC_API_KEY: "leak", HOME: "/evil" }, message: "m", continued: false, door: 4040, base });
    expect(Object.keys(run.env).sort()).toEqual(["DO_NOT_TRACK", "HOME", "MAIPAI_GATEWAY_URL", "MAIPAI_KEY", "PATH", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_SESSION_DIR", "PI_SKIP_VERSION_CHECK", "PI_TELEMETRY"]);
    expect(JSON.stringify(run.env)).not.toContain("leak");
    expect(HUB_ENV.test("ANTHROPIC_API_KEY")).toBe(false);
    expect(run.env.PI_CODING_AGENT_DIR).toBe(join(scratch, "config", "pi"));
  });
});
