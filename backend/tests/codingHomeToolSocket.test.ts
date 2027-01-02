// CODE-HOMETOOL-ACP-01: Home's one tool for an outside agent (start_helper) on one owner-only unix socket per turn.
// Three layers: the socket itself (modes, one connection, lifetime), the checks made at every call (ask, cap, size, live turn), and the whole path through
// Home's routes with a stand-in adapter that reaches the tool the way a real program does (fixtures/acp-home-tool-agent.mjs).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { createAcpAgent } from "@/lib/codingAcp";
import { pendingRequestsFor, type PermissionRequest } from "@/lib/codingBridge";
import { childrenOf } from "@/lib/codingChildren";
import { createFence, fenceSettings } from "@/lib/codingFence";
import { homeMcpOffered } from "@/lib/codingHomeMcp";
import {
  HOME_TOOL_BRIDGE, HOME_TOOL_BRIEF_MAX, HOME_TOOL_CALLS_PER_TURN, __resetHomeToolCountersForTests, __setHomeToolBridgeForTests, __setHomeToolSocketRootForTests,
  helperStartRequest, homeToolCounters, homeToolForTurns, isHomeToolAsk, openHomeToolSocket, openHomeToolTurn, sweepHomeToolSockets,
} from "@/lib/codingHomeToolSocket";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { createCodingSession, getCodingSession, listCodingSessions } from "@/lib/codingSessions";
import { registerCodingAgent } from "@/lib/codingTurns";
import { TestClient } from "./client";
import { useTestHomes, until } from "./codingClaudeCodeHarness";
import { fakeAgent } from "./codingFakes";
import { input, person as makePerson, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

setDefaultTimeout(60_000);
const AGENT = join(import.meta.dir, "fixtures", "acp-home-tool-agent.mjs");
// The root is short on purpose: a unix socket path has a hard length limit.
let root = ""; let undo: (() => void) | null = null;
beforeEach(() => { root = mkdtempSync("/tmp/ht-"); __setHomeToolSocketRootForTests(root); __setHomeToolBridgeForTests(process.execPath); __resetHomeToolCountersForTests(); });
// A helper's own turn ends a moment after the test's last check: wait for it, so nothing writes into the next test's fresh database.
const quiet = async (): Promise<void> => { if (undo) await until(() => db.select({ state: codingSessions.state }).from(codingSessions).all().every((r) => r.state !== "working" && r.state !== "queued"), 5000).catch(() => undefined); };
afterEach(async () => { await quiet(); __setHomeToolSocketRootForTests(null); __setHomeToolBridgeForTests(null); setOutsideCredentialCheck(null); undo?.(); undo = null; });

/** A client of the socket, as the bridge program would be: lines in, lines out. */
function lines(path: string) {
  const sock = connect(path); let buf = ""; const got: any[] = []; let closed = false; let n = 1;
  sock.on("error", () => { closed = true; }); sock.on("close", () => { closed = true; });
  sock.on("data", (d) => { buf += String(d); let at: number; while ((at = buf.indexOf("\n")) >= 0) { got.push(JSON.parse(buf.slice(0, at))); buf = buf.slice(at + 1); } });
  return {
    got, closed: () => closed, end: () => sock.destroy(), raw: (text: string) => sock.write(text),
    async request(method: string, params: unknown = {}): Promise<any> { const id = n++; sock.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); await until(() => closed || got.some((m) => m.id === id), 4000).catch(() => undefined); return got.find((m) => m.id === id) ?? null; },
  };
}
const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8);
const echo = async (r: { id?: unknown; method: string }) => ({ jsonrpc: "2.0" as const, id: (r.id ?? null) as number | null, result: { heard: r.method } });

describe("the socket: one per turn, owner only, one connection", () => {
  test("folder 0700, socket 0600, a random name inside the root, a path short enough for macOS, and the stdio entry is the bridge with exactly that path", async () => {
    __setHomeToolBridgeForTests(null);
    if (!existsSync(HOME_TOOL_BRIDGE)) return; // the bridge is part of macOS; elsewhere the tool is not offered (covered below)
    const a = (await openHomeToolSocket({ root, serve: echo }))!; const b = (await openHomeToolSocket({ root, serve: echo }))!;
    try {
      expect(mode(join(a.path, ".."))).toBe("700"); expect(mode(a.path)).toBe("600"); expect(mode(root)).toBe("700");
      expect(Buffer.byteLength(a.path)).toBeLessThanOrEqual(103);
      expect(a.path).not.toBe(b.path); expect(a.path).toMatch(/\/[0-9a-f]{12}\/h\.sock$/);
      expect(a.server).toEqual({ name: "home", command: "/usr/bin/nc", args: ["-U", a.path], env: [] });
    } finally { await a.close(); await b.close(); }
  });

  test("lines go in and answers come back in order; a line that is not JSON is skipped and the connection lives on", async () => {
    const s = (await openHomeToolSocket({ root, serve: echo }))!;
    try {
      const c = lines(s.path);
      c.raw("this is not json\n");
      expect((await c.request("tools/list")).result).toEqual({ heard: "tools/list" });
      expect((await c.request("ping")).result).toEqual({ heard: "ping" });
      c.end();
    } finally { await s.close(); }
  });

  test("a second connection is dropped unanswered, while the first is open and after it closed", async () => {
    const s = (await openHomeToolSocket({ root, serve: echo }))!;
    try {
      const one = lines(s.path); expect(await one.request("ping")).not.toBeNull();
      const two = lines(s.path); expect(await two.request("ping")).toBeNull(); expect(two.closed()).toBe(true);
      one.end();
      const three = lines(s.path); expect(await three.request("ping")).toBeNull();
      expect(homeToolCounters().second_connection).toBe(2);
    } finally { await s.close(); }
  });

  test("closing removes the socket and its folder; the sweep at start removes what a crash left", async () => {
    const s = (await openHomeToolSocket({ root, serve: echo }))!;
    await s.close(); await s.close();
    expect(existsSync(s.path)).toBe(false); expect(readdirSync(root)).toEqual([]);
    mkdirSync(join(root, "0123456789ab")); writeFileSync(join(root, "0123456789ab", "h.sock"), "");
    expect(sweepHomeToolSockets(root)).toBe(1); expect(readdirSync(root)).toEqual([]);
    expect(sweepHomeToolSockets(join(root, "never-made"))).toBe(0);
  });

  test("no socket is made when its path would be too long or the bridge program is missing: the tool is just not offered", async () => {
    const deep = join(root, "d".repeat(90)); mkdirSync(deep);
    expect(await openHomeToolSocket({ root: deep, serve: echo })).toBeNull();
    __setHomeToolBridgeForTests(join(root, "no-such-program"));
    expect(await openHomeToolSocket({ root, serve: echo })).toBeNull();
    expect(homeToolCounters()).toMatchObject({ path_too_long: 1, bridge_missing: 1 });
  });
});

describe("the fence names that one socket and nothing else", () => {
  const base = { worker: "claude-code" as const, workspace: "/w/s1", personBase: "/d/coding-accounts/p1", acpRoot: "/opt/acp", denyRoots: [] };
  test("the settings carry exactly the path given, and no socket setting at all without one", () => {
    expect((fenceSettings({ ...base, unixSockets: ["/d/coding-sock/ab/h.sock"] }).network as Record<string, unknown>).allowUnixSockets).toEqual(["/d/coding-sock/ab/h.sock"]);
    expect("allowUnixSockets" in fenceSettings(base).network).toBe(false);
    expect("allowLocalBinding" in fenceSettings({ ...base, unixSockets: ["/x/h.sock"] }).network).toBe(false);
  });
  test("only macOS can name one socket, so the tool stays off inside the fence on Linux", () => {
    expect(createFence({ acpRoot: () => "/opt/acp", platformName: "darwin", selfTest: false }).allowsOneSocket?.()).toBe(true);
    expect(createFence({ acpRoot: () => "/opt/acp", platformName: "linux", selfTest: false }).allowsOneSocket?.()).toBe(false);
  });
});

describe("the checks at every call", () => {
  let a: PersonRow; let sessionId = ""; let asked: PermissionRequest[] = []; let answer: "allow" | "deny" = "allow"; let live = true;
  const open = async () => (await openHomeToolTurn({ root, person: () => a, sessionId, permit: async (r) => { asked.push(r); return answer; }, live: () => live }))!;
  const call = (c: ReturnType<typeof lines>, brief = "Grep for TODOs\nand list them") => c.request("tools/call", { name: "start_helper", arguments: { brief } });
  beforeEach(() => {
    const rig = startRig(); undo = rig.restore; rig.agent.autoFinish?.();
    registerCodingAgent("codex", fakeAgent().agent); setOutsideCredentialCheck(() => true);
    a = makePerson(); sessionId = createCodingSession(a, input({ worker: "codex" })).id; asked = []; answer = "allow"; live = true;
  });

  test("a yes starts exactly one local helper owned by the same person; Home's ask names the first line of the brief and is not a 'for this session' kind", async () => {
    const t = await open(); const c = lines(t.path);
    try {
      expect((await c.request("tools/list")).result.tools.map((x: { name: string }) => x.name)).toEqual(["start_helper"]);
      const r = await call(c);
      expect(r.result.isError).toBe(false);
      expect(asked).toEqual([{ effect: "command", detail: { command: "Start a local helper: Grep for TODOs" }, helper_start: true }]);
      const kids = childrenOf(a, sessionId); expect(kids.length).toBe(1); expect(kids[0]!.worker).toBe("local");
      expect(getCodingSession(makePerson(), kids[0]!.session_id)).toBeNull();
      expect(homeToolCounters().started).toBe(1);
    } finally { c.end(); await t.close(); }
  });

  test("a no starts nothing and reads as a plain tool failure", async () => {
    answer = "deny"; const t = await open(); const c = lines(t.path);
    try {
      const r = await call(c);
      expect(r.error).toBeUndefined(); expect(r.result.isError).toBe(true); expect(r.result.content[0].text).toContain("said no");
      expect(childrenOf(a, sessionId)).toEqual([]); expect(homeToolCounters().denied).toBe(1);
    } finally { c.end(); await t.close(); }
  });

  test("an outside agent is never answered by Home's own ask or a program's yes: with no turn host to hold its card, nothing starts", async () => {
    const t = await open(); const c = lines(t.path);
    try {
      t.credit();
      const r = await c.request("tools/call", { name: "start_helper", arguments: { brief: "Review it", worker: "claude-code" } });
      expect(r.result.isError).toBe(true); expect(r.result.content[0].text).toMatch(/said no/i);
      expect(asked).toEqual([]); expect(childrenOf(a, sessionId)).toEqual([]);
    } finally { c.end(); await t.close(); }
  });

  test("a yes already given to the program's own ask is used once: no second ask for that call, and the call after it asks again", async () => {
    const t = await open(); const c = lines(t.path);
    try {
      t.credit();
      expect((await call(c)).result.isError).toBe(false); expect(asked.length).toBe(0);
      await call(c, "A second helper"); expect(asked.length).toBe(1);
    } finally { c.end(); await t.close(); }
  });

  test(`more than ${HOME_TOOL_CALLS_PER_TURN} calls in a turn, or a brief over ${HOME_TOOL_BRIEF_MAX} characters, is refused in plain words with no ask`, async () => {
    answer = "deny"; const t = await open(); const c = lines(t.path);
    try {
      const long = await call(c, "x".repeat(HOME_TOOL_BRIEF_MAX + 1));
      expect(long.result.isError).toBe(true); expect(long.result.content[0].text).toContain("too long"); expect(asked.length).toBe(0);
      await call(c); await call(c); expect(asked.length).toBe(2);
      const over = await call(c);
      expect(over.result.isError).toBe(true); expect(over.result.content[0].text).toContain(`at most ${HOME_TOOL_CALLS_PER_TURN}`); expect(asked.length).toBe(2);
      expect(homeToolCounters()).toMatchObject({ too_long: 1, over_cap: 1, denied: 2 });
    } finally { c.end(); await t.close(); }
  });

  test("a tool Home does not offer, a call sent as a notification, and a call after the turn ended start nothing and show no ask", async () => {
    const t = await open(); const c = lines(t.path);
    try {
      const other = await c.request("tools/call", { name: "home_delete_everything", arguments: {} });
      expect(other.result.isError).toBe(true); expect(other.result.content[0].text).toMatch(/not offered/i);
      c.raw(`${JSON.stringify({ jsonrpc: "2.0", method: "tools/call", params: { name: "start_helper", arguments: { brief: "no id" } } })}\n`);
      expect((await c.request("ping")).result).toEqual({});
      live = false;
      const late = await call(c);
      expect(late.result.isError).toBe(true); expect(late.result.content[0].text).toContain("turn is over");
      expect(asked).toEqual([]); expect(childrenOf(a, sessionId)).toEqual([]);
    } finally { c.end(); await t.close(); }
  });

  test("the person is read again at every call: once they are gone, nothing is served", async () => {
    let who: PersonRow | null = a;
    const t = (await openHomeToolTurn({ root, person: () => who, sessionId, permit: async () => "allow", live: () => true }))!; const c = lines(t.path);
    try { who = null; expect((await c.request("tools/list")).error.code).toBe(-32001); expect((await call(c)).result.isError).toBe(true); expect(childrenOf(a, sessionId)).toEqual([]); }
    finally { c.end(); await t.close(); }
  });

  test("what is recorded is outcomes only, and the helpers recognise the program's own ask for the tool", () => {
    expect(Object.keys(homeToolCounters()).sort()).toEqual(["bridge_missing", "denied", "not_live", "over_cap", "path_too_long", "refused", "second_connection", "started", "too_long"]);
    expect(isHomeToolAsk({ toolCall: { title: "home: start_helper" } })).toBe(true);
    expect(isHomeToolAsk({ toolCall: { title: "mcp__home__start_helper" } })).toBe(true);
    expect(isHomeToolAsk({ toolCall: { title: "home: start_helper && rm -rf /" } })).toBe(false);
    expect(isHomeToolAsk({ toolCall: { title: "Bash" } })).toBe(false);
    expect(helperStartRequest("\n\n  First real line  \nmore")).toEqual({ effect: "command", detail: { command: "Start a local helper: First real line" }, helper_start: true });
  });
});

describe("through Home's routes, with a program that reaches the tool over the declared socket", () => {
  type View = { session: { state: string; mode: string }; requests: { request_id: string; effect: string; session_scope?: boolean }[] };
  let client: TestClient; let actor: PersonRow;
  beforeEach(async () => {
    const rig = startRig(); undo = rig.restore; rig.agent.autoFinish?.(); client = new TestClient(); useTestHomes();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    setOutsideCredentialCheck(() => true);
    const workspace = mkdtempSync(join(tmpdir(), "ht-work-"));
    registerCodingAgent("claude-code", createAcpAgent({ worker: "claude-code", launch: () => ({ cmd: process.execPath, args: [AGENT] }), workspaceOf: () => workspace, personOf: () => actor.id, mayUseOutside: () => true, homeTool: homeToolForTurns() }));
  });
  const view = async (id: string): Promise<View> => (await (await client.get(`/api/code/sessions/${id}`)).json()) as View;
  const talk = async (id: string): Promise<string> => JSON.stringify(await (await client.get(`/api/code/sessions/${id}/messages`)).json());
  const start = async (level: string, text: string): Promise<string> => {
    const { id } = (await (await client.post("/api/code/sessions", input({ mode: level, worker: "claude-code", ...(level === "auto_edit" ? { confirm: "allow" } : {}) }))).json()) as { id: string };
    expect(id).toMatch(/^csess-/);
    await client.post(`/api/code/sessions/${id}/messages`, { text });
    return id;
  };
  /** The stand-in's own report, which it sends as its answer. */
  const report = async (id: string): Promise<any> => {
    let found: any = null;
    await until(async () => { const walk = (v: unknown): void => { if (typeof v === "string") { if (v.startsWith("{\"server\"")) { try { found = JSON.parse(v); } catch { /* still streaming */ } } } else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x); }; walk(await (await client.get(`/api/code/sessions/${id}/messages`)).json()); return found !== null; }, 15_000);
    return found;
  };
  const answerCard = async (id: string, answer: "allow" | "deny"): Promise<View["requests"][number]> => {
    await until(() => pendingRequestsFor(actor.id, id).length === 1);
    const v = await view(id); const card = v.requests[0]!;
    expect(v.session.state).toBe("needs_you");
    expect((await client.post(`/api/code/sessions/${id}/requests/${card.request_id}`, { answer })).status).toBe(200);
    return card;
  };

  test("the program is given one stdio tool server named home, the bridge with one socket path, and sees exactly one tool", async () => {
    const id = await start("plan", "look");
    const r = await report(id);
    expect(r.server).toEqual({ command: process.execPath, flag: "-U", extra: 2, keys: ["args", "command", "env", "name"] });
    expect(r.init).toBe("home"); expect(r.tools).toEqual(["start_helper"]);
    await until(() => readdirSync(root).length === 0);
  });

  test("Asks first: one card that names the helper and the first line of the brief, no 'for this session'; a yes starts exactly one local helper of the same person", async () => {
    const id = await start("ask", "call");
    const card = await answerCard(id, "allow");
    expect(card.effect).toBe("command"); expect(card.session_scope).toBeUndefined();
    const r = await report(id);
    expect(r.calls.length).toBe(1); expect(r.calls[0].isError).toBe(false);
    const said = await talk(id); expect(said).toContain("Start a local helper: Find the TODO lines, part 1"); expect(said).not.toContain("Second line that the card does not show");
    const kids = childrenOf(actor, id); expect(kids.length).toBe(1); expect(kids[0]!.worker).toBe("local");
    expect(listCodingSessions(makePerson()).length).toBe(0);
    expect(homeToolCounters().started).toBe(1);
  });

  test("Asks first, and the person says no: nothing starts", async () => {
    const id = await start("ask", "call");
    await answerCard(id, "deny");
    const r = await report(id);
    expect(r.calls[0].isError).toBe(true); expect(childrenOf(actor, id)).toEqual([]);
  });

  test("Plans only: no card, nothing starts, the program reads a plain no", async () => {
    const id = await start("plan", "call");
    const r = await report(id);
    expect(r.calls[0].isError).toBe(true); expect(r.calls[0].text).toContain("said no");
    expect((await view(id)).requests).toEqual([]); expect(childrenOf(actor, id)).toEqual([]);
  });

  test("Edits by itself: the level answers, no card, one helper", async () => {
    const id = await start("auto_edit", "call");
    const r = await report(id);
    expect(r.calls[0].isError).toBe(false); expect(childrenOf(actor, id).length).toBe(1);
  });

  test("a program that asks Home first (as Claude Code does) gets one card, not two: the yes covers that one call and is sent back as a one-time yes", async () => {
    const id = await start("ask", "askfirst call");
    const card = await answerCard(id, "allow");
    expect(card.session_scope).toBeUndefined();
    const r = await report(id); // reached only if no second card held the turn
    expect(r.asks).toEqual(["yes"]); expect(r.calls[0].isError).toBe(false); expect(childrenOf(actor, id).length).toBe(1);
    expect(await talk(id)).toContain("Start a local helper: Find the TODO lines, part 1");
  });

  test("a program that asks first and is told no never calls, and nothing starts", async () => {
    const id = await start("ask", "askfirst call");
    await answerCard(id, "deny");
    const r = await report(id);
    expect(r.asks).toEqual(["no"]); expect(r.calls).toEqual([]); expect(childrenOf(actor, id)).toEqual([]);
  });

  test("a second connection, a tool Home does not offer and a call sent as a notification all come to nothing, with no card", async () => {
    const id = await start("ask", "second othertool notify");
    const r = await report(id);
    expect(r.second).toBe("dropped"); expect(r.calls).toEqual([{ isError: true, text: expect.stringMatching(/not offered/i) }]);
    expect((await view(id)).requests).toEqual([]); expect(childrenOf(actor, id)).toEqual([]);
  });

  test("an oversized brief and a fourth call in one turn are refused in plain words", async () => {
    const long = await report(await start("auto_edit", "long call"));
    expect(long.calls[0].isError).toBe(true); expect(long.calls[0].text).toContain("too long");
    const id = await start("auto_edit", "call call call call");
    const r = await report(id);
    expect(r.calls.length).toBe(4); expect(r.calls[3].isError).toBe(true); expect(r.calls[3].text).toContain("at most 3");
    expect(childrenOf(actor, id).length).toBe(r.calls.filter((c: { isError: boolean }) => !c.isError).length);
  });

  test("the socket lives only while the turn does: 0700 and 0600 while it runs, gone after the turn ends and after a stop", async () => {
    const id = await start("plan", "hang");
    await until(async () => (await talk(id)).includes("HANGING"));
    const dirs = readdirSync(root); expect(dirs.length).toBe(1);
    expect(mode(join(root, dirs[0]!))).toBe("700"); expect(mode(join(root, dirs[0]!, "h.sock"))).toBe("600");
    expect((await client.post(`/api/code/sessions/${id}/stop`, {})).status).toBe(200);
    await until(() => readdirSync(root).length === 0);
  });

  test("who is never offered it: the local coder and Claude API get no tool server, and a teen or child cannot have an outside session at all", () => {
    expect(homeMcpOffered("local")).toBe(false); expect(homeMcpOffered("claude-api")).toBe(false); expect(homeMcpOffered(null)).toBe(false);
    for (const role of ["teen", "child"] as const) expect(() => createCodingSession(makePerson(role), input({ worker: "claude-code" }))).toThrow();
  });
});
