// Coding on another computer, slice 1 (threat review P1-P7). Risky surface: a new key scope, pairing and a channel that drives a person's computer.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { codingSessions, people, sessions } from "@/db/schema";
import { listApiKeys, resolveApiKeyOutcome, revokeApiKey } from "@/lib/apiKeys";
import { __resetComputersForTests, computerById, createPairingCode, listOwnComputers, pairComputer, revokeComputer } from "@/lib/codingComputers";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { createCodingSession, listCodingEnvironments, settleSessionsAtStartup } from "@/lib/codingSessions";
import { setCodingRuntime, stopCodingSession, submitTurn, turnFinished } from "@/lib/codingTurns";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { listCodingMessages } from "@/lib/codingTranscript";
import { setHouseholdSettingValue, writeLayerRow } from "@/lib/settings";
import { createGrant } from "@/lib/grants";
import { grantAccess } from "@/lib/computerAccess";
import type { PersonRow } from "@/types";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let home: ReturnType<typeof Bun.serve> | null = null;
let sockets: WebSocket[] = [];
beforeEach(() => {
  rig = startRig(); __resetComputersForTests(); __resetRateLimiterForTests();
  setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
});
afterEach(() => { for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null; __resetComputersForTests(); rig.restore(); });

const pair = (p = owner()) => { const { code } = createPairingCode(p); const got = pairComputer({ code, name: "Studio", platform: "macos" })!; return { p, id: got.computer_id, key: got.key }; };
const cookieFor = (personId: string) => { const token = `t-${crypto.randomUUID()}`; db.insert(sessions).values({ id: token, personId, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run(); return `session=${token}`; };
/** PC-GRANTS-01: once the computer has said what it offers, its pairer (an admin) gives a person the folders. */
const give = async (id: string, by: PersonRow, to: PersonRow = by) => { await until(() => computerById(id)!.offeredFolders?.length); grantAccess(by, computerById(id)!, { person_id: to.id, level: "folders", folders: computerById(id)!.offeredFolders! }); };
const until = async (check: () => unknown) => { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error("timed out"); };

/** A hub that sees every caller as a tailnet device over https. */
const tailnetHome = () => Bun.serve({ port: 0, hostname: "127.0.0.1", websocket, fetch: (req, server) => app.fetch(new Request(req.url.replace(/^http:/, "https:"), req), { requestIP: () => ({ address: "100.64.0.5", family: "IPv4", port: 1 }), upgrade: (_r: Request, options: never) => server.upgrade(req, options) }) });

async function connect(key: string, folders = ["site"]) {
  home ??= Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
  const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never);
  sockets.push(ws);
  const frames: Array<Record<string, unknown>> = []; const closed: number[] = [];
  ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
  ws.onclose = (e) => closed.push(e.code);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
  ws.send(JSON.stringify({ t: "hello", protocol: 2, folders }));
  return { ws, frames, closed, send: (frame: object) => ws.send(JSON.stringify(frame)) };
}

describe("pairing", () => {
  test("a code is eight characters, works once, and five wrong tries void it", () => {
    const p = owner();
    const { code } = createPairingCode(p);
    expect(code).toHaveLength(8);
    expect(pairComputer({ code, name: "A", platform: "macos" })).not.toBeNull();
    expect(pairComputer({ code, name: "A", platform: "macos" })).toBeNull();
    const next = createPairingCode(p).code;
    for (let i = 0; i < 5; i++) expect(pairComputer({ code: "WRONGONE", name: "A", platform: "macos" })).toBeNull();
    expect(pairComputer({ code: next, name: "A", platform: "macos" })).toBeNull();
  });
  test("a code expires after ten minutes and a new one replaces the old", () => {
    const p = owner();
    const old = createPairingCode(p, 0).code; const next = createPairingCode(p, 0).code;
    expect(pairComputer({ code: old, name: "A", platform: "macos" }, 1)).toBeNull();
    expect(pairComputer({ code: next, name: "A", platform: "macos" }, 10 * 60_000 + 1)).toBeNull();
  });
  test("only an admin who may use Coding with keys pairs one", async () => {
    for (const role of ["adult", "teen", "child"] as const) {
      const p = person(role);
      const { code } = createPairingCode(p);
      expect(pairComputer({ code, name: "A", platform: "macos" })).toBeNull();
    }
    const p = owner(); const { code } = createPairingCode(p);
    db.update(people).set({ role: "adult" }).where(eq(people.id, p.id)).run();
    expect(pairComputer({ code, name: "A", platform: "macos" })).toBeNull();
  });
  test("the pair route refuses a public address", async () => {
    const res = await app.request("https://localhost/api/code/computers/pair", { method: "POST", headers: { host: "localhost", "content-type": "application/json", "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify({ code: "ABCDEFGH", name: "A", platform: "macos" }) }, { server: { requestIP: () => ({ address: "203.0.113.9", family: "IPv4", port: 1 }) } });
    expect(res.status).toBe(403);
  });
});

describe("the helper key", () => {
  test("opens nothing but the channel and is not listed with personal keys", async () => {
    const { p, key } = pair();
    expect(resolveApiKeyOutcome(key, "helper").ok).toBe(true);
    for (const scope of ["turn", "code", "settings", "diagnose", "engine"] as const) expect(resolveApiKeyOutcome(key, scope).ok).toBe(false);
    expect(listApiKeys(p)).toEqual([]);
    const ask = (path: string, method = "GET") => app.request(`https://localhost${path}`, { method, headers: { host: "localhost", authorization: `Bearer ${key}`, "x-api-key": key, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
    for (const [path, method] of [["/api/turn", "POST"], ["/api/settings/api-keys", "GET"], ["/code/v1/messages", "POST"], ["/v1/chat/completions", "POST"], ["/api/code/computers", "GET"], ["/api/code/sessions", "GET"]] as const) {
      expect((await ask(path, method)).status).toBeGreaterThanOrEqual(401);
    }
  });
  test("a bad key is refused at connect", async () => {
    const { id, key } = pair(); revokeComputer(id);
    await expect(connect(key)).rejects.toThrow();
  });
  test("revoke closes the channel at once; a key revoked behind its back closes it within one message", async () => {
    const a = pair(); const first = await connect(a.key);
    revokeComputer(a.id);
    await until(() => first.closed.includes(4401));
    const b = pair(a.p); const second = await connect(b.key);
    await until(() => computerById(b.id)!.offeredFolders?.length);
    revokeApiKey(a.p.id, db.select().from((await import("@/db/schema")).codingComputers).all().find((c) => c.id === b.id)!.keyId);
    second.send({ t: "hello", protocol: 2, folders: ["other"] });
    await until(() => second.closed.includes(4401));
  });
  test("losing the grant ends the channel", async () => {
    const a = pair(); const c = await connect(a.key);
    writeLayerRow(a.p.id, "coding.person.api_keys", "false");
    c.send({ t: "hello", protocol: 2, folders: ["site"] });
    await until(() => c.closed.includes(4401));
  });
});

describe("an open channel and the household's switches", () => {
  for (const [name, key, value] of [["coding turned off", "coding.enabled", false], ["coding paused", "coding.paused", true]] as const) {
    test(`${name} closes it without unpairing, and no new one opens`, async () => {
      const a = pair(); const c = await connect(a.key);
      setHouseholdSettingValue(key, value);
      c.send({ t: "hello", protocol: 2, folders: ["site"] });
      await until(() => c.closed.includes(4403));
      await expect(connect(a.key)).rejects.toThrow();
      expect(resolveApiKeyOutcome(a.key, "helper").ok).toBe(true);
    });
  }
  test("turning away access off closes a channel from a tailnet address", async () => {
    setHouseholdSettingValue("coding.api.away", true);
    home = tailnetHome();
    const a = pair(); const c = await connect(a.key);
    await until(() => computerById(a.id)!.offeredFolders?.length);
    setHouseholdSettingValue("coding.api.away", false);
    c.send({ t: "hello", protocol: 2, folders: ["site"] });
    await until(() => c.closed.includes(4403));
  });
});

describe("a session on a paired computer", () => {
  async function session(folders = ["site"]) {
    const a = pair(); const c = await connect(a.key, folders);
    await give(a.id, a.p);
    const s = createCodingSession(a.p, input({ environment_id: `computer:${a.id}` }));
    return { ...a, c, s };
  }
  test("it is listed as computer:<id> and only for who holds a grant; folder names with a path are dropped", async () => {
    const a = pair(); await connect(a.key, ["site", "/etc", "..", "a\\b"]);
    await give(a.id, a.p);
    expect(listCodingEnvironments(a.p).at(-1)).toMatchObject({ id: `computer:${a.id}`, folders: ["site"], online: true });
    const other = person();
    expect(listCodingEnvironments(other)).toHaveLength(1);
    expect(() => createCodingSession(other, input({ environment_id: `computer:${a.id}` }))).toThrow();
    expect(() => createCodingSession(a.p, input({ environment_id: `computer:${a.id}`, folder: "/etc" }))).toThrow();
  });
  test("a turn sends one run frame with a folder name and no path, streams events and finishes; its key ends with it", async () => {
    const { p, c, s } = await session();
    const { turn_id } = submitTurn(p, s.id, "say hello");
    await until(() => c.frames.length);
    const run = c.frames[0]!;
    expect(Object.keys(run).sort()).toEqual(["continue", "engine", "env", "folder", "hub_data", "level", "message", "protected", "protocol", "session_id", "t"]);
    expect(run).toMatchObject({ t: "run", session_id: s.id, folder: "site", continue: false });
    const env = run.env as Record<string, string>;
    expect(JSON.parse(env.MAIPAI_MODELS_JSON!).providers.maipai.baseUrl).toBe(`http://127.0.0.1:${home!.port}/code/v1`);
    const options = { apiKey: env.MAIPAI_KEY! };
    expect(resolveApiKeyOutcome(options.apiKey, "code").ok).toBe(true);
    c.send({ t: "event", session_id: s.id, line: JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hello from the computer" } }) });
    c.send({ t: "done", session_id: s.id, exit: 0 });
    await turnFinished(turn_id);
    expect(JSON.stringify(listCodingMessages(p.id, s.id))).toContain("hello from the computer");
    expect(resolveApiKeyOutcome(options.apiKey, "code").ok).toBe(false);
  });
  test("a refusal fails the turn with its reason", async () => {
    const { p, c, s } = await session();
    const { turn_id } = submitTurn(p, s.id, "go");
    await until(() => c.frames.length);
    c.send({ t: "refused", session_id: s.id, reason: "sandbox_leaks" });
    await turnFinished(turn_id);
    expect(JSON.stringify(listCodingMessages(p.id, s.id))).toContain("sandbox_leaks");
  });
  test("a computer whose agent could not be checked says so", async () => {
    const { p, c, s } = await session();
    const { turn_id } = submitTurn(p, s.id, "go");
    await until(() => c.frames.length);
    c.send({ t: "refused", session_id: s.id, reason: "agent_unverified" });
    await turnFinished(turn_id);
    expect(JSON.stringify(listCodingMessages(p.id, s.id))).toContain("agent_unverified");
  });
  test("no hub workspace is opened for it: files and handoff are refused too", async () => {
    const { p, s } = await session();
    for (const path of ["files", "handoff"]) {
      const res = await app.request(`https://localhost/api/code/sessions/${s.id}/${path}`, { headers: { host: "localhost", cookie: cookieFor(p.id) } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
      expect([path, res.status]).toEqual([path, 409]);
    }
  });
  test("a hub restart ends the key a computer still holds", async () => {
    const { p, c, s } = await session();
    submitTurn(p, s.id, "go");
    await until(() => c.frames.length);
    const key = (c.frames[0]!.env as Record<string, string>).MAIPAI_KEY!;
    expect(resolveApiKeyOutcome(key, "code").ok).toBe(true);
    settleSessionsAtStartup();
    expect(resolveApiKeyOutcome(key, "code").ok).toBe(false);
  });
  test("stop on the hub sends stop; stop on the computer ends the turn", async () => {
    const { p, c, s } = await session();
    const first = submitTurn(p, s.id, "go");
    await until(() => c.frames.length);
    stopCodingSession(p, s.id);
    await turnFinished(first.turn_id);
    await until(() => c.frames.some((f) => f.t === "stop"));
    const second = submitTurn(p, s.id, "again");
    await until(() => c.frames.filter((f) => f.t === "run").length === 2);
    c.send({ t: "stopped", session_id: s.id });
    await turnFinished(second.turn_id);
    expect(db.select().from(codingSessions).where(eq(codingSessions.id, s.id)).get()!.state).toBe("idle");
  });
  test("an offline or unpaired computer takes no message, and never falls back to the hub sandbox", async () => {
    const { p, c, s, id } = await session();
    c.ws.close();
    await until(() => !listOwnComputers(p.id)[0]!.online);
    expect(() => submitTurn(p, s.id, "go")).toThrow(/not connected/);
    revokeComputer(id);
    expect(computerById(id)).not.toBeNull();
    expect(() => submitTurn(p, s.id, "go")).toThrow(/not connected/);
  });
});

describe("desktop control is for an adult's own computer (RULES D1)", () => {
  const ask = async (key?: string) => (await app.request("https://localhost/api/code/computers/desktop", { headers: { host: "localhost", ...(key ? { "x-api-key": key } : {}) } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } })).status;
  test("an adult may; no key and a revoked key may not", async () => {
    const a = pair();
    expect(await ask(a.key)).toBe(200);
    expect(await ask()).toBe(401);
    revokeComputer(a.id);
    expect(await ask(a.key)).toBe(401);
  });
  test("a computer given to a child or teen is refused, whoever paired it", async () => {
    for (const role of ["child", "teen"] as const) {
      const a = pair(); const p = person(role); await connect(a.key);
      createGrant({ id: a.p.id, role: "owner" }, { person: p.id, action: "use:code", effect: "allow" });
      writeLayerRow(p.id, "coding.person.api_keys", "true");
      expect(await ask(a.key)).toBe(200);
      await give(a.id, a.p, p);
      expect(await ask(a.key)).toBe(403);
    }
  });
  test("a person made a child or a guest after pairing is refused at the next ask", async () => {
    for (const role of ["child", "teen", "guest"] as const) {
      const p = owner(); const a = pair(p);
      expect(await ask(a.key)).toBe(200);
      db.update(people).set({ role }).where(eq(people.id, p.id)).run();
      expect(await ask(a.key)).not.toBe(200);
    }
  });
  test("a guest with adult controls cannot use desktop control", async () => {
    const p = owner(); const a = pair(p); const guest = person("adult");
    db.update(people).set({ role: "guest", controls: "adult" }).where(eq(people.id, guest.id)).run();
    await connect(a.key);
    createGrant({ id: p.id, role: "owner" }, { person: guest.id, action: "use:code", effect: "allow" });
    writeLayerRow(guest.id, "coding.person.api_keys", "true");
    await expect(give(a.id, p, guest)).rejects.toThrow(/may not work on a computer/);
  });
});

describe("renaming a computer", () => {
  const patch = (id: string, name: unknown, personId: string) => app.request(`/api/code/computers/${id}`, { method: "PATCH", headers: { cookie: cookieFor(personId), "content-type": "application/json" }, body: JSON.stringify({ name }) });
  test("whoever paired it renames it, and every list says the new name", async () => {
    const { p, id } = pair();
    const before = computerById(id)!;
    expect((await patch(id, "  Office Mac  ", p.id)).status).toBe(200);
    const after = computerById(id)!;
    expect(after.name).toBe("Office Mac");
    expect(after.hlc).not.toBe(before.hlc);
  });
  test("an empty or very long name is refused, and another adult cannot rename it", async () => {
    const { p, id } = pair();
    expect((await patch(id, "   ", p.id)).status).toBe(400);
    expect((await patch(id, "x".repeat(61), p.id)).status).toBe(400);
    expect((await patch(id, "Mine now", person("adult").id)).status).toBe(404);
    expect(computerById(id)!.name).toBe("Studio");
  });
});
