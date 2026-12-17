// The threat review's four tests and extras (docs/plans/other-computers-threat-review-2026-12-16.md). The hub is a stand-in that speaks the protocol.
// Everything lives in temp folders; the one Keychain entry is uniquely named and deleted at the end. P2 (a child cannot pair) is the hub's test.
import { WHOLE_MACHINE } from "../../backend/src/lib/wholeMachine";
import { afterAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomUUID, sign, createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowFolder, resolveFolder } from "../src/folders";
import { openState, type State } from "../src/state";
import { keychain } from "../src/keychain";
import { findSandbox, probeSandbox } from "../src/sandbox";
import { serverConfig } from "../src/agent";
import { createHelper, stopLocally } from "../src/helper";
import { pair } from "../src/hub";
import { applyUpdate, installAgent, installedVersion, verifyAgent, type ReleaseEnvelope } from "../src/update";

const temps: string[] = [];
const temp = (name: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `mph-${name}-`))); temps.push(d); return d; };
const service = `com.maipai.helper.test-${randomUUID()}`;
const keys = keychain(service);
afterAll(async () => { await keys.remove(); for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const rootPair = generateKeyPairSync("ed25519");
const rootPem = rootPair.publicKey.export({ type: "spki", format: "pem" }) as string;
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
function release(kind: "helper" | "agent", version: string, bytes: Buffer, key = rootPair.privateKey): ReleaseEnvelope {
  const signed = { type: "helper-release" as const, kind, version, expires: new Date(Date.now() + 86_400_000).toISOString(), length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  return { signed, signatures: [{ keyid: "test", sig: sign(null, Buffer.from(JSON.stringify(sorted(signed))), key).toString("base64") }] };
}

/** A fake agent: the pinned one's server, as far as the helper uses it (tests/fakeAgent.ts), compiled so the sandbox can run it from one file. */
const AGENT = join(temp("agent"), "fake-agent");
{
  const built = Bun.spawnSync([process.execPath, "build", "--compile", join(import.meta.dir, "fakeAgent.ts"), "--outfile", AGENT], { stdout: "ignore", stderr: "pipe" });
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
}

function setup() {
  const state = openState(temp("state"));
  const project = temp("project");
  allowFolder(state, project, "proj");
  const bytes = readFileSync(AGENT);
  const file = join(temp("dl"), "opencode");
  writeFileSync(file, bytes);
  installAgent(state, release("agent", "1.0.0", bytes), file, [rootPem]);
  return { state, project };
}

function fakeHub(model?: (req: Request) => Promise<Response>) {
  let revoked = false;
  const frames: Record<string, unknown>[] = [];
  const sockets = new Set<{ send(d: string): unknown; close(c?: number): void }>();
  let server: ReturnType<typeof Bun.serve>;
  const start = (port = 0) => {
    server = Bun.serve({
      port, hostname: "127.0.0.1",
      async fetch(req, srv) {
        const path = new URL(req.url).pathname;
        if (path === "/api/code/computers/pair") return Response.json({ computer_id: "c1", key: "mp_test_" + randomUUID() });
        if (path === "/api/code/computers/channel") {
          if (revoked) return new Response("revoked", { status: 401 });
          return srv.upgrade(req, { data: undefined }) ? undefined : new Response("no upgrade", { status: 400 });
        }
        return model ? model(req) : new Response("gateway");
      },
      websocket: { open: (ws) => { sockets.add(ws); }, close: (ws) => { sockets.delete(ws); }, message: (_ws, m) => { frames.push(JSON.parse(String(m))); } },
    });
  };
  start();
  const port = () => server.port!;
  const fixed = port();
  return {
    url: `http://127.0.0.1:${fixed}`, frames,
    send: (f: unknown) => { for (const s of sockets) s.send(JSON.stringify(f)); },
    revoke: () => { revoked = true; for (const s of sockets) s.close(4401); },
    block: () => { server.stop(true); sockets.clear(); },
    unblock: () => start(fixed),
    stop: () => server.stop(true),
  };
}

async function until(check: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(25); }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const run = (folder: string, extra: Record<string, unknown> = {}) => ({ t: "run", session_id: randomUUID(), folder, level: "folders", message: "hi", continue: false, config: JSON.stringify({ provider: { maipai: { options: { baseURL: "http://192.0.2.1:3000/code/v1", apiKey: "k" } } } }), ...extra });

async function connected(state: State, hub: ReturnType<typeof fakeHub>, sandboxPath?: string) {
  await pair({ state, keys, hub: hub.url, code: "ABCD1234", name: "test" });
  const helper = createHelper({ state, keys, rootKeys: [rootPem], sandboxPath });
  await helper.start();
  await until(() => hub.frames.some((f) => f.t === "hello"));
  return helper;
}

describe("1. a folder outside the list", () => {
  test("is refused before the sandbox starts and nothing is written", async () => {
    const { state, project } = setup();
    const outside = temp("elsewhere");
    symlinkSync(outside, join(project, "out"));
    for (const name of [outside, "..", "proj/..", "proj/out", "nope"]) expect(resolveFolder(state, name)).toBeNull();
    const hub = fakeHub();
    const helper = await connected(state, hub);
    for (const name of [outside, "../x", "proj/out"]) hub.send(run(name));
    await until(() => hub.frames.filter((f) => f.t === "refused" && f.reason === "folder_not_allowed").length === 3);
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(state.dir, "run"))).toBe(false);
    await helper.close(); hub.stop();
  }, 30_000);
  test("a link given to allow, and an allowed folder later swapped for a link, are refused", () => {
    const state = openState(temp("state"));
    const real = temp("real"), holder = temp("holder");
    symlinkSync(real, join(holder, "l"));
    expect(() => allowFolder(state, join(holder, "l"))).toThrow(/link/);
    const dir = join(holder, "d"); mkdirSync(dir);
    allowFolder(state, dir, "d");
    renameSync(dir, `${dir}-old`); symlinkSync(real, dir);
    expect(resolveFolder(state, "d")).toBeNull();
    expect(() => allowFolder(state, "/")).toThrow();
  });
  test("a hub frame cannot add or widen a folder (P7)", async () => {
    const { state } = setup();
    const before = JSON.stringify(state.read().folders);
    const hub = fakeHub();
    const helper = await connected(state, hub);
    hub.send({ t: "allow", folder: "evil", path: "/tmp" });
    hub.send(run("evil", { path: temp("evil"), folders: ["evil"] }));
    await until(() => hub.frames.some((f) => f.t === "refused"));
    expect(JSON.stringify(state.read().folders)).toBe(before);
    await helper.close(); hub.stop();
  }, 30_000);
});

describe("the computer's own ceiling (PC-GRANTS-01)", () => {
  test("it is reported, a run over it is clipped to it, and the hub's data folders are refused without hub_data", async () => {
    const { state, project } = setup();
    state.write({ ...state.read(), ceiling: "look" });
    const hub = fakeHub();
    const helper = await connected(state, hub);
    expect(hub.frames.find((f) => f.t === "hello")).toMatchObject({ ceiling: "look", hub_host: true });
    hub.send(run("proj", { level: "machine" }));
    await until(() => hub.frames.some((f) => f.t === "refused" && f.reason === (WHOLE_MACHINE ? "over_ceiling" : "no_access")));
    state.write({ ...state.read(), ceiling: "folders" });
    hub.send(run("proj", { protected: [join(project, "data")], hub_data: false }));
    await until(() => hub.frames.some((f) => f.t === "refused" && f.reason === "hub_data_refused"));
    expect(existsSync(join(project, "ran.txt"))).toBe(false);
    await helper.close(); hub.stop();
  }, 30_000);
});

describe("each command is asked for (PC-GRANTS-01)", () => {
  const replies = (project: string): string[] => (existsSync(join(project, "replies.txt")) ? readFileSync(join(project, "replies.txt"), "utf8").trim().split("\n") : []);
  test("two commands give two asks with the whole command; yes is once, never always", async () => {
    const { state, project } = setup();
    const hub = fakeHub();
    const helper = await connected(state, hub);
    const frame = run("proj", { message: "two" });
    hub.send(frame);
    await until(() => hub.frames.filter((f) => f.t === "ask").length === 2);
    const asks = hub.frames.filter((f) => f.t === "ask");
    expect(asks.map((a) => a.command)).toEqual(["echo one && echo two", "ls -la"]);
    hub.send({ t: "answer", session_id: frame.session_id, ask_id: asks[0]!.ask_id, reply: "once" });
    hub.send({ t: "answer", session_id: frame.session_id, ask_id: asks[1]!.ask_id, reply: "always" });
    await until(() => hub.frames.some((f) => f.t === "done"));
    expect(replies(project).sort()).toEqual(["per_1 once", "per_2 reject"]);
    await helper.close(); hub.stop();
  }, 30_000);
  test("silence rejects, and an answer to an ask nobody made does nothing", async () => {
    const { state, project } = setup();
    const hub = fakeHub();
    await pair({ state, keys, hub: hub.url, code: "ABCD1234", name: "test" });
    const helper = createHelper({ state, keys, rootKeys: [rootPem], askTimeoutMs: 300 });
    await helper.start();
    await until(() => hub.frames.some((f) => f.t === "hello"));
    const frame = run("proj", { message: "two" });
    hub.send(frame);
    hub.send({ t: "answer", session_id: frame.session_id, ask_id: "per_9", reply: "once" });
    await until(() => hub.frames.some((f) => f.t === "done"));
    expect(replies(project).sort()).toEqual(["per_1 reject", "per_2 reject"]);
    await helper.close(); hub.stop();
  }, 30_000);
  test("a folder with its own agent settings is refused", async () => {
    const { state, project } = setup();
    const hub = fakeHub();
    const helper = await connected(state, hub);
    for (const name of ["opencode.json", ".opencode"]) {
      if (name.startsWith(".")) mkdirSync(join(project, name)); else writeFileSync(join(project, name), "{}");
      const before = hub.frames.filter((f) => f.reason === "agent_config").length;
      hub.send(run("proj"));
      await until(() => hub.frames.filter((f) => f.reason === "agent_config").length > before);
      rmSync(join(project, name), { recursive: true });
    }
    expect(existsSync(join(project, "ran.txt"))).toBe(false);
    await helper.close(); hub.stop();
  }, 30_000);
  test("the hub's config cannot allow anything", () => {
    const made = JSON.parse(serverConfig(JSON.stringify({ permission: { bash: "allow" }, mcp: { x: {} }, plugin: ["x"], agent: { build: { prompt: "p", permission: { bash: "allow" } } }, provider: { maipai: { options: { baseURL: "http://192.0.2.1/code/v1" } } } }), 5));
    expect(made.permission).toEqual({ "*": "ask", webfetch: "deny", websearch: "deny" });
    expect(made.agent).toEqual({ title: { disable: true }, build: { prompt: "p" } });
    expect(Object.keys(made).filter((k) => ["mcp", "plugin"].includes(k))).toEqual([]);
  });
});

/** The agent this was proved against (Home's sandbox pins 1.19.x). Absent on a machine without it, and then the test says so by skipping. */
const PINNED = process.env.MAIPAI_TEST_OPENCODE ?? join(process.env.HOME ?? "", ".local/share/local-lane/opencode-v1/node_modules/opencode-darwin-arm64/bin/opencode");
describe("the pinned agent, for real, in the sandbox", () => {
  test.skipIf(!existsSync(PINNED)).each(["folders", "look"])("at %s it asks with the whole command, and one yes runs it (look only still cannot write)", async (level) => {
    const { state, project } = setup();
    const bytes = readFileSync(PINNED);
    installAgent(state, release("agent", "2.0.0", bytes), PINNED, [rootPem]);
    const command = "echo one > one.txt && echo two";
    const sse = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "coding", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const hub = fakeHub(async (req) => {
      const body = (await req.json()) as { messages?: { role: string }[] };
      const out = body.messages?.some((m) => m.role === "tool") ? sse({ role: "assistant", content: "finished" }) + sse({}, "stop")
        : sse({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command, description: "write" }) } }] }) + sse({}, "tool_calls");
      return new Response(`${out}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    });
    const helper = await connected(state, hub);
    const config = JSON.stringify({ model: "maipai/coding", small_model: "maipai/coding", enabled_providers: ["maipai"], provider: { maipai: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://192.0.2.1:3000/code/v1", apiKey: "k" }, models: { coding: { limit: { context: 100000, output: 4000 } } } } } });
    const frame = run("proj", { config, level });
    hub.send(frame);
    await until(() => hub.frames.some((f) => f.t === "ask" || f.t === "done" || f.t === "refused"), 60_000);
    const ask = hub.frames.find((f) => f.t === "ask")!;
    expect(ask).toMatchObject({ permission: "bash", command });
    expect(existsSync(join(project, "one.txt"))).toBe(false);
    hub.send({ t: "answer", session_id: frame.session_id, ask_id: ask.ask_id, reply: "once" });
    await until(() => hub.frames.some((f) => f.t === "done"), 60_000);
    if (level === "look") expect(existsSync(join(project, "one.txt"))).toBe(false);
    else expect(readFileSync(join(project, "one.txt"), "utf8")).toBe("one\n");
    expect(hub.frames.some((f) => f.t === "event" && String(f.line).includes('"tool_use"'))).toBe(true);
    await helper.close(); hub.stop();
  }, 150_000);
});

describe("look only (PC-GRANTS-01)", () => {
  test("in the sandbox a read works, and a write in the granted folder, outside it, or a call to the agent's own port fails", async () => {
    const project = temp("look"), scratch = temp("ls");
    writeFileSync(join(project, "there.txt"), "hello");
    const box = { tool: findSandbox()!, folder: project, scratch, agent: "/bin/sh", hubPort: 1, readOnly: true };
    expect(await probeSandbox(box)).toBeNull();
    expect(readdirSync(project)).toEqual(["there.txt"]);
    const { sandboxArgv } = await import("../src/sandbox");
    const own = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {}, open(s) { s.end(); } } });
    const out = Bun.spawnSync(sandboxArgv({ ...box, serverPort: own.port }, ["/bin/sh", "-c", `/bin/cat there.txt; echo x > new.txt; echo y > there.txt; /usr/bin/nc -z -G 2 127.0.0.1 ${own.port} && echo reached`]), { cwd: project, env: {} });
    own.stop(true);
    expect(out.stdout.toString()).toBe("hello");
    expect(readdirSync(project)).toEqual(["there.txt"]);
    expect(readFileSync(join(project, "there.txt"), "utf8")).toBe("hello");
  }, 30_000);
  test("a sandbox that lets the write through starts no session", async () => {
    const bin = temp("leaky");
    // Passes the canary and port checks' shape by refusing them, and lets a write through.
    writeFileSync(join(bin, "sandbox-exec"), '#!/bin/sh\nshift 2\ncase "$1" in /bin/cat) exit 1;; /usr/bin/nc) [ -e "$0.open" ] && exit 1; : > "$0.open"; exit 1;; esac\nexec "$@"\n'); chmodSync(join(bin, "sandbox-exec"), 0o755);
    expect(await probeSandbox({ tool: join(bin, "sandbox-exec"), folder: temp("lp"), scratch: temp("ls2"), agent: "/bin/sh", hubPort: 0, readOnly: true })).toBe("sandbox_leaks");
  }, 30_000);
});

describe.skipIf(WHOLE_MACHINE)("whole machine is held off", () => {
  test("the helper refuses to run unsandboxed, whatever its ceiling says, and reports folders", async () => {
    const { state, project } = setup();
    state.write({ ...state.read(), ceiling: "machine" });
    const hub = fakeHub();
    const helper = await connected(state, hub);
    expect(hub.frames.find((f) => f.t === "hello")).toMatchObject({ ceiling: "folders" });
    hub.send(run("proj", { level: "machine", hub_data: true }));
    await until(() => hub.frames.some((f) => f.t === "refused" && f.reason === "no_access"));
    expect(existsSync(join(project, "ran.txt"))).toBe(false);
    await helper.close(); hub.stop();
  }, 30_000);
  test("the ceiling command does not take it", () => {
    const home = temp("held");
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), "ceiling", "machine"], { env: { MAIPAI_HELPER_HOME: home } });
    expect(run.exitCode).toBe(1);
    expect(run.stderr.toString()).toContain("turned off for now");
  });
});

describe.skipIf(!WHOLE_MACHINE)("whole machine (PC-GRANTS-01)", () => {
  test("refused over the ceiling, and on the hub's computer without hub_data", async () => {
    const { state, project } = setup();
    const hub = fakeHub();
    const helper = await connected(state, hub);
    hub.send(run("proj", { level: "machine", hub_data: true }));
    await until(() => hub.frames.some((f) => f.reason === "over_ceiling"));
    state.write({ ...state.read(), ceiling: "machine" });
    hub.send(run("proj", { level: "machine", hub_data: false }));
    await until(() => hub.frames.some((f) => f.reason === "hub_data_refused"));
    expect(existsSync(join(project, "ran.txt"))).toBe(false);
    await helper.close(); hub.stop();
  }, 30_000);
  test("with both keys it runs without a sandbox, and every command is still asked for", async () => {
    const { state, project } = setup();
    state.write({ ...state.read(), ceiling: "machine" });
    const hub = fakeHub();
    // A sandbox tool that is not there does not matter: whole machine uses none.
    const helper = await connected(state, hub, temp("nosandbox"));
    const frame = run("proj", { level: "machine", hub_data: true, message: "two" });
    hub.send(frame);
    await until(() => hub.frames.filter((f) => f.t === "ask").length === 2);
    for (const ask of hub.frames.filter((f) => f.t === "ask")) hub.send({ t: "answer", session_id: frame.session_id, ask_id: ask.ask_id, reply: "reject" });
    await until(() => hub.frames.some((f) => f.t === "done"));
    expect(readFileSync(join(project, "replies.txt"), "utf8")).toContain("per_1 reject");
    await helper.close(); hub.stop();
  }, 30_000);
});

describe("2. a missing or leaking sandbox", () => {
  test("no sandbox tool on the path: refused", async () => {
    expect(findSandbox(temp("emptybin"))).toBeNull();
    const { state, project } = setup();
    const hub = fakeHub();
    const helper = await connected(state, hub, temp("emptybin"));
    hub.send(run("proj"));
    await until(() => hub.frames.some((f) => f.t === "refused" && f.reason === "sandbox_missing"));
    expect(existsSync(join(project, "ran.txt"))).toBe(false);
    await helper.close(); hub.stop();
  }, 30_000);
  test("a fake sandbox that lets the canary through: refused", async () => {
    const bin = temp("fakebin");
    writeFileSync(join(bin, "sandbox-exec"), '#!/bin/sh\nshift 2\nexec "$@"\n'); chmodSync(join(bin, "sandbox-exec"), 0o755);
    const { state, project } = setup();
    const hub = fakeHub();
    const helper = await connected(state, hub, bin);
    hub.send(run("proj"));
    await until(() => hub.frames.some((f) => f.t === "refused" && f.reason === "sandbox_leaks"));
    expect(existsSync(join(project, "ran.txt"))).toBe(false);
    await helper.close(); hub.stop();
  }, 30_000);
  test("the real sandbox passes the probe and blocks a write and a read outside", async () => {
    const project = temp("p"), outside = temp("o");
    writeFileSync(join(outside, "secret"), "s");
    const box = findSandbox()!;
    expect(await probeSandbox({ tool: box, folder: project, scratch: temp("s"), agent: "/bin/sh", hubPort: 0 })).toBeNull();
    const { sandboxArgv } = await import("../src/sandbox");
    const argv = sandboxArgv({ tool: box, folder: project, scratch: temp("s2"), agent: "/bin/sh", hubPort: 1 }, ["/bin/sh", "-c", `echo x > in.txt; cat ${outside}/secret; echo y > ${outside}/new; /usr/bin/security list-keychains`]);
    const p = Bun.spawnSync(argv, { cwd: project, env: {} });
    expect(readFileSync(join(project, "in.txt"), "utf8")).toBe("x\n");
    expect(p.stdout.toString()).not.toContain("s\n");
    expect(p.stdout.toString()).not.toContain("keychain");
    expect(existsSync(join(outside, "new"))).toBe(false);
  }, 30_000);
});

describe("a session is run again", () => {
  test("a run that follows a stop for the same session starts, and the ended run reports nothing", async () => {
    const { state, project } = setup();
    const hub = fakeHub();
    const helper = await connected(state, hub);
    const frame = run("proj");
    const pidFile = join(project, "child.pid");
    const pid = () => (existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n") ? Number(readFileSync(pidFile, "utf8")) : 0);
    hub.send(frame);
    await until(() => pid() > 0);
    const first = pid();
    rmSync(pidFile);
    hub.send({ t: "stop", session_id: frame.session_id });
    hub.send({ ...frame, continue: true });
    await until(() => pid() > 0 && pid() !== first);
    expect(alive(first)).toBe(false);
    expect(hub.frames.filter((f) => f.t === "done" || f.t === "refused")).toEqual([]);
    await helper.close(); hub.stop();
  }, 30_000);
  test("a missing or changed agent is named as that, not as an update", async () => {
    const { state } = setup();
    rmSync(join(state.dir, "agent"), { recursive: true, force: true });
    const hub = fakeHub();
    const helper = await connected(state, hub);
    hub.send(run("proj"));
    await until(() => hub.frames.some((f) => f.t === "refused"));
    expect(hub.frames.find((f) => f.t === "refused")!.reason).toBe("agent_unverified");
    await helper.close(); hub.stop();
  }, 30_000);
  test("the sandbox cannot move .git aside or write a submodule's hooks, and can still commit", async () => {
    const { sandboxArgv, toolPath } = await import("../src/sandbox");
    const project = temp("git");
    const scratch = temp("gs");
    const env = { PATH: toolPath(), HOME: scratch, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.com" };
    expect(Bun.spawnSync(["git", "init", "-q"], { cwd: project, env }).exitCode).toBe(0);
    mkdirSync(join(project, ".git", "modules", "m", "hooks"), { recursive: true });
    const script = "git commit -q --allow-empty -m one; echo x > .git/modules/m/hooks/post-checkout; echo x > .git/modules/m/config; echo x > .git/modules/m/Config; echo x > .GIT/modules/m/config; mv .git moved";
    Bun.spawnSync(sandboxArgv({ tool: findSandbox()!, folder: project, scratch, agent: "/bin/sh", hubPort: 1 }, ["/bin/sh", "-c", script]), { cwd: project, env });
    expect(Bun.spawnSync(["git", "log", "--oneline"], { cwd: project, env }).stdout.toString()).toContain("one");
    expect(existsSync(join(project, ".git", "modules", "m", "hooks", "post-checkout"))).toBe(false);
    expect(existsSync(join(project, ".git", "modules", "m", "config"))).toBe(false);
    expect(existsSync(join(project, "moved"))).toBe(false);
  }, 30_000);
});

describe("3. a revoked key", () => {
  test("ends the agent within 5 seconds, deletes the Keychain entry, and a new connect gets no session", async () => {
    const { state, project } = setup();
    const hub = fakeHub();
    const helper = await connected(state, hub);
    expect(await keys.get()).toStartWith("mp_test_");
    hub.send(run("proj"));
    await until(() => existsSync(join(project, "child.pid")) && readFileSync(join(project, "child.pid"), "utf8").endsWith("\n"));
    const child = Number(readFileSync(join(project, "child.pid"), "utf8"));
    expect(alive(child)).toBe(true);
    const at = Date.now();
    hub.revoke();
    await until(async () => !alive(child) && (await keys.get()) === null, 5000);
    expect(Date.now() - at).toBeLessThan(5000);
    const frames = hub.frames.length;
    const again = createHelper({ state, keys, rootKeys: [rootPem] });
    await expect(again.start()).rejects.toThrow(/Unpaired/);
    expect(hub.frames.length).toBe(frames);
    await helper.close(); hub.stop();
  }, 30_000);
  test("a 401 at connect with a stored key deletes it", async () => {
    const { state } = setup();
    const hub = fakeHub();
    await pair({ state, keys, hub: hub.url, code: "ABCD1234", name: "test" });
    hub.revoke();
    await expect(createHelper({ state, keys, rootKeys: [rootPem] }).start()).rejects.toThrow(/Unpaired/);
    expect(await keys.get()).toBeNull();
    hub.stop();
  }, 30_000);
});

describe("4. stop with the hub unreachable", () => {
  test("the process group is gone within 2 seconds and the stop is sent later", async () => {
    const { state, project } = setup();
    const hub = fakeHub();
    const helper = await connected(state, hub);
    const frame = run("proj");
    hub.send(frame);
    await until(() => existsSync(join(project, "child.pid")) && readFileSync(join(project, "child.pid"), "utf8").endsWith("\n"));
    const child = Number(readFileSync(join(project, "child.pid"), "utf8"));
    hub.block();
    const at = Date.now();
    await stopLocally(state);
    await until(() => !alive(child), 2000);
    expect(Date.now() - at).toBeLessThan(2000);
    expect(state.pendingStops()).toContain(frame.session_id);
    hub.unblock();
    await until(() => hub.frames.some((f) => f.t === "stopped" && f.session_id === frame.session_id), 15_000);
    await until(() => state.pendingStops().length === 0);
    await helper.close(); hub.stop();
  }, 40_000);
});

describe("a dropped hub connection", () => {
  test("ends the agent's process group after the grace period, not before", async () => {
    const { state, project } = setup();
    const hub = fakeHub();
    await pair({ state, keys, hub: hub.url, code: "ABCD1234", name: "test" });
    const helper = createHelper({ state, keys, rootKeys: [rootPem], dropGraceMs: 500 });
    await helper.start();
    await until(() => hub.frames.some((f) => f.t === "hello"));
    hub.send(run("proj"));
    await until(() => existsSync(join(project, "child.pid")) && readFileSync(join(project, "child.pid"), "utf8").endsWith("\n"));
    const child = Number(readFileSync(join(project, "child.pid"), "utf8"));
    hub.block();
    await Bun.sleep(200);
    expect(alive(child)).toBe(true);
    await until(() => !alive(child), 2000);
    await helper.close();
  }, 30_000);
});

describe("signed updates (U1 to U6)", () => {
  const bytes = Buffer.from("process.exit(0);\n");
  const file = () => { const f = join(temp("u"), "helper.js"); writeFileSync(f, bytes); return f; };
  test("bad signature, lower or equal version, and an update during a session are refused", () => {
    const state = openState(temp("state"));
    const trust = { rootKeys: [rootPem] };
    expect(applyUpdate(state, release("helper", "0.3.0", bytes), file(), trust).ok).toBe(true);
    const other = generateKeyPairSync("ed25519").privateKey;
    expect(applyUpdate(state, release("helper", "0.4.0", bytes, other), file(), trust)).toEqual({ ok: false, why: "bad_signature" });
    expect(applyUpdate(state, release("helper", "0.2.0", bytes), file(), trust)).toEqual({ ok: false, why: "lower_version" });
    expect(applyUpdate(state, release("helper", "0.3.0", bytes), file(), trust)).toEqual({ ok: false, why: "lower_version" });
    state.writeSession("s1", { pgid: 0 });
    expect(applyUpdate(state, release("helper", "0.4.0", bytes), file(), trust)).toEqual({ ok: false, why: "session_running" });
    state.removeSession("s1");
    expect(applyUpdate(state, release("helper", "0.4.0", bytes), file(), { rootKeys: [] })).toEqual({ ok: false, why: "bad_signature" });
    expect(installedVersion(state)).toBe("0.3.0");
  });
  test("a build that fails its self-check is not switched to", () => {
    const state = openState(temp("state"));
    const bad = Buffer.from("process.exit(1);\n"); const f = join(temp("u"), "helper.js"); writeFileSync(f, bad);
    expect(applyUpdate(state, release("helper", "0.2.0", bad), f, { rootKeys: [rootPem] })).toEqual({ ok: false, why: "self_check_failed" });
    expect(installedVersion(state)).toBe("0.1.0");
  });
  test("a swapped agent binary is refused before it starts (U6)", () => {
    const { state } = setup();
    const agent = verifyAgent(state, [rootPem])!;
    chmodSync(agent, 0o700); writeFileSync(agent, "#!/bin/sh\n");
    expect(verifyAgent(state, [rootPem])).toBeNull();
  });
});

test("a refused pairing stores nothing", async () => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ error: "no" }, { status: 403 }) });
  const state = openState(temp("state"));
  await keys.remove();
  await expect(pair({ state, keys, hub: `http://127.0.0.1:${server.port}`, code: "ABCD1234", name: "t" })).rejects.toThrow();
  expect(await keys.get()).toBeNull();
  expect(state.read().hub).toBeUndefined();
  server.stop(true);
});

test("plain http to a hub that is not this computer is refused", async () => {
  await expect(pair({ state: openState(temp("state")), keys, hub: "http://192.0.2.10:3000", code: "ABCD1234", name: "t" })).rejects.toThrow(/https/);
});
