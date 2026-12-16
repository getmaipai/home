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
const until = async (check: () => unknown) => { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error("timed out"); };

/** A hub that sees every caller as a tailnet device over https. */
const tailnetHome = () => Bun.serve({ port: 0, websocket, fetch: (req, server) => app.fetch(new Request(req.url.replace(/^http:/, "https:"), req), { requestIP: () => ({ address: "100.64.0.5", family: "IPv4", port: 1 }), upgrade: (_r: Request, options: never) => server.upgrade(req, options) }) });

async function connect(key: string, folders = ["site"]) {
  home ??= Bun.serve({ port: 0, fetch: (req, server) => app.fetch(req, server), websocket });
  const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never);
  sockets.push(ws);
  const frames: Array<Record<string, unknown>> = []; const closed: number[] = [];
  ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
  ws.onclose = (e) => closed.push(e.code);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
  ws.send(JSON.stringify({ t: "hello", folders }));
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
  test("a guest and a minor without a grant cannot make or redeem a code", async () => {
    for (const role of ["child", "teen"] as const) {
      const p = person(role);
      const { code } = createPairingCode(p);
      expect(pairComputer({ code, name: "A", platform: "macos" })).toBeNull();
    }
    const p = person(); const { code } = createPairingCode(p);
    db.update(people).set({ role: "guest" }).where(eq(people.id, p.id)).run();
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
    await until(() => listOwnComputers(a.p.id)[0]?.folders.length);
    revokeApiKey(a.p.id, db.select().from((await import("@/db/schema")).codingComputers).all().find((c) => c.id === b.id)!.keyId);
    second.send({ t: "hello", folders: ["other"] });
    await until(() => second.closed.includes(4401));
  });
  test("losing the grant ends the channel", async () => {
    const a = pair(person()); const c = await connect(a.key);
    writeLayerRow(a.p.id, "coding.person.api_keys", "false");
    c.send({ t: "hello", folders: ["site"] });
    await until(() => c.closed.includes(4401));
  });
});

describe("who set up a minor's computer (P2)", () => {
  const allow = (by: PersonRow, to: PersonRow) => {
    expect(createGrant({ id: by.id, role: "owner" }, { person: to.id, action: "use:code", effect: "allow" }).ok).toBe(true);
    writeLayerRow(to.id, "coding.person.api_keys", "true");
  };
  test("the computer records the adult the grant names, and the admin list shows them", async () => {
    const boss = owner(); const teen = person("teen"); allow(boss, teen);
    const a = pair(teen);
    expect(computerById(a.id)!.setUpByPersonId).toBe(boss.id);
    const res = await app.request("https://localhost/api/code/computers", { headers: { host: "localhost", cookie: cookieFor(boss.id) } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
    expect(await res.json()).toMatchObject([{ id: a.id, set_up_by: boss.displayName }]);
    const own = pair(boss);
    expect(computerById(own.id)!.setUpByPersonId).toBeNull();
  });
  test("a grant whose granter is no longer an adult who can act names nobody: refused, and an open channel closes", async () => {
    const boss = owner(); const teen = person("teen"); allow(boss, teen);
    const c = await connect(pair(teen).key);
    const { code } = createPairingCode(teen);
    db.update(people).set({ enabled: false }).where(eq(people.id, boss.id)).run();
    expect(pairComputer({ code, name: "B", platform: "macos" })).toBeNull();
    c.send({ t: "hello", folders: ["site"] });
    await until(() => c.closed.length);
  });
});

describe("an open channel and the household's switches", () => {
  for (const [name, key, value] of [["coding turned off", "coding.enabled", false], ["coding paused", "coding.paused", true]] as const) {
    test(`${name} closes it without unpairing, and no new one opens`, async () => {
      const a = pair(); const c = await connect(a.key);
      setHouseholdSettingValue(key, value);
      c.send({ t: "hello", folders: ["site"] });
      await until(() => c.closed.includes(4403));
      await expect(connect(a.key)).rejects.toThrow();
      expect(resolveApiKeyOutcome(a.key, "helper").ok).toBe(true);
    });
  }
  test("turning away access off closes a channel from a tailnet address", async () => {
    setHouseholdSettingValue("coding.api.away", true);
    home = tailnetHome();
    const a = pair(); const c = await connect(a.key);
    await until(() => listOwnComputers(a.p.id)[0]?.folders.length);
    setHouseholdSettingValue("coding.api.away", false);
    c.send({ t: "hello", folders: ["site"] });
    await until(() => c.closed.includes(4403));
  });
});

describe("a session on a paired computer", () => {
  async function session(folders = ["site"]) {
    const a = pair(); const c = await connect(a.key, folders);
    await until(() => listOwnComputers(a.p.id)[0]?.folders.length);
    const s = createCodingSession(a.p, input({ environment_id: `computer:${a.id}` }));
    return { ...a, c, s };
  }
  test("it is listed as computer:<id> and only for its owner; folder names with a path are dropped", async () => {
    const a = pair(); await connect(a.key, ["site", "/etc", "..", "a\\b"]);
    await until(() => listOwnComputers(a.p.id)[0]?.folders.length);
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
    expect(Object.keys(run).sort()).toEqual(["config", "continue", "folder", "message", "session_id", "t"]);
    expect(run).toMatchObject({ t: "run", session_id: s.id, folder: "site", continue: false });
    const options = JSON.parse(String(run.config)).provider.maipai.options;
    expect(options.baseURL).toBe(`http://127.0.0.1:${home!.port}/code/v1`);
    expect(resolveApiKeyOutcome(options.apiKey, "code").ok).toBe(true);
    c.send({ t: "event", session_id: s.id, line: JSON.stringify({ type: "text", part: { text: "hello from the computer" } }) });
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
    for (const path of ["files", "handoff", "changes"]) {
      const res = await app.request(`https://localhost/api/code/sessions/${s.id}/${path}`, { headers: { host: "localhost", cookie: cookieFor(p.id) } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
      expect([path, res.status]).toEqual([path, 409]);
    }
  });
  test("a hub restart ends the key a computer still holds", async () => {
    const { p, c, s } = await session();
    submitTurn(p, s.id, "go");
    await until(() => c.frames.length);
    const key = JSON.parse(String(c.frames[0]!.config)).provider.maipai.options.apiKey;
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
  test("a child or teen is refused even with the admin's grant that let them pair", async () => {
    const boss = owner();
    for (const role of ["child", "teen"] as const) {
      const p = person(role);
      createGrant({ id: boss.id, role: "owner" }, { person: p.id, action: "use:code", effect: "allow" });
      writeLayerRow(p.id, "coding.person.api_keys", "true");
      expect(await ask(pair(p).key)).toBe(403);
    }
  });
  test("a person made a child or a guest after pairing is refused at the next ask", async () => {
    for (const role of ["child", "teen", "guest"] as const) {
      const p = person(); const a = pair(p);
      expect(await ask(a.key)).toBe(200);
      db.update(people).set({ role }).where(eq(people.id, p.id)).run();
      expect(await ask(a.key)).not.toBe(200);
    }
  });
});
