// P2-T6: per-person Code accounts. An API key (Anthropic, OpenAI) goes through the household secrets path; "use the login on this computer" only
// detects that the installed claude or codex program is signed in and never reads, copies or stores its token. Usage is stored per person and rolled
// up to a parent session. Limits show only where the agent reported them. Children and teens never have or use an external credential.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingCredentials, codingUsage, people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import {
  __setLoginProbeForTests, apiKeyForRun, clearApiKey, credentialStatus, detectLogin, limitsFor, mayHaveExternalCredential, recordLimits, recordUsage,
  setApiKey, usageSummary,
} from "@/lib/codingAccounts";
import { outsideWorkerAllowed } from "@/lib/codingOutsideAdmin";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { TestClient } from "./client";
import { person, startRig } from "./codingRig";

const ANT = "sk-ant-api03-TESTONLYabcdefghijklmnopqrstuvwxyz0123456789";
const OAI = "sk-proj-TESTONLYabcdefghijklmnopqrstuvwxyz0123456789ABCD";
const LOGIN_TOKEN = "sk-ant-oat01-LOGINTOKENSHOULDNEVERBESEEN0123456789abcdef";
let rig: ReturnType<typeof startRig>; let logs: string[]; let origLog: typeof console.log; let origErr: typeof console.error; let origWarn: typeof console.warn;
beforeEach(() => {
  rig = startRig(); logs = [];
  origLog = console.log; origErr = console.error; origWarn = console.warn;
  console.log = (...a) => { logs.push(a.join(" ")); }; console.error = console.log; console.warn = console.log;
});
afterEach(() => { console.log = origLog; console.error = origErr; console.warn = origWarn; __setLoginProbeForTests(null); rig.restore(); });
const everything = () => JSON.stringify([db.select().from(codingCredentials).all(), db.select().from(codingUsage).all(), logs]);

describe("who may have an external credential", () => {
  test("an adult may; a child, a teen and a child-controlled guest may not", () => {
    expect(mayHaveExternalCredential(person("adult"))).toBe(true);
    expect(mayHaveExternalCredential(person("owner"))).toBe(true);
    expect(mayHaveExternalCredential(person("teen"))).toBe(false);
    expect(mayHaveExternalCredential(person("child"))).toBe(false);
  });
  test("setting a key for a child or a teen is refused and stores nothing", () => {
    for (const role of ["child", "teen"] as const) {
      const r = setApiKey(person(role), "anthropic", ANT);
      expect(r).toMatchObject({ ok: false, reason: "not_allowed" });
    }
    expect(db.select().from(codingCredentials).all()).toEqual([]);
  });
  test("a key planted for someone who is now a teen is never handed to a run, and the status hides it", () => {
    const p = person("adult"); setApiKey(p, "anthropic", ANT);
    db.update(people).set({ role: "teen" }).where(eq(people.id, p.id)).run();
    const teen = { ...p, role: "teen" } as typeof p;
    expect(apiKeyForRun(teen, "anthropic")).toBeNull();
    expect(credentialStatus(teen).allowed).toBe(false);
  });
  test("an adult's key reaches a run for that adult only", () => {
    const a = person("adult"); const b = person("adult"); setApiKey(a, "anthropic", ANT);
    expect(apiKeyForRun(a, "anthropic")).toBe(ANT);
    expect(apiKeyForRun(b, "anthropic")).toBeNull();
  });
});

describe("API keys use the secrets path", () => {
  test("stored encrypted, never plaintext, status says present with a prefix and length only", () => {
    const p = person("adult"); expect(setApiKey(p, "anthropic", ANT)).toMatchObject({ ok: true });
    const row = db.select().from(codingCredentials).all()[0]!;
    expect(JSON.stringify(row)).not.toContain(ANT);
    expect(JSON.stringify(row)).not.toContain("TESTONLY");
    const s = credentialStatus(p);
    expect(JSON.stringify(s)).not.toContain("TESTONLY");
    expect(s.agents.find((x) => x.id === "claude_api")).toMatchObject({ kind: "api_key", state: "ready" });
    expect(s.agents.find((x) => x.id === "openai_api")).toMatchObject({ kind: "api_key", state: "not_set_up" });
  });
  test("a key of the wrong shape is refused without echoing it", () => {
    const p = person("adult");
    const r = setApiKey(p, "anthropic", "not-a-key-TESTONLY");
    expect(r).toMatchObject({ ok: false, reason: "bad_key" });
    expect(JSON.stringify(r)).not.toContain("TESTONLY");
    expect(setApiKey(p, "openai", ANT)).toMatchObject({ ok: false, reason: "bad_key" });
  });
  test("a second save replaces the key; clear removes it", () => {
    const p = person("adult"); setApiKey(p, "openai", OAI); setApiKey(p, "openai", OAI.replace("TESTONLY", "OTHERONE"));
    expect(apiKeyForRun(p, "openai")).toContain("OTHERONE");
    clearApiKey(p, "openai"); expect(apiKeyForRun(p, "openai")).toBeNull();
    expect(credentialStatus(p).agents.find((x) => x.id === "openai_api")!.state).toBe("not_set_up");
  });
});

describe("login detection never touches the token", () => {
  test("a signed-in program is ready; the probe's other output is dropped", async () => {
    __setLoginProbeForTests(async (program) => ({ ran: true, exit: 0, out: JSON.stringify({ loggedIn: true, token: LOGIN_TOKEN, program }) }));
    const p = person("adult");
    const r = await detectLogin(p, "claude_code");
    expect(r).toMatchObject({ id: "claude_code", kind: "login", state: "ready" });
    expect(JSON.stringify(r)).not.toContain(LOGIN_TOKEN);
    expect(everything()).not.toContain(LOGIN_TOKEN);
  });
  test("not signed in, not installed, and a probe that fails each give their own state", async () => {
    const p = person("adult");
    __setLoginProbeForTests(async () => ({ ran: true, exit: 1, out: "Not logged in" }));
    expect((await detectLogin(p, "codex")).state).toBe("not_set_up");
    __setLoginProbeForTests(async () => ({ ran: false, exit: null, out: "" }));
    expect((await detectLogin(p, "codex")).state).toBe("not_installed");
  });
  test("a child or teen is refused before any program runs", async () => {
    let ran = false; __setLoginProbeForTests(async () => { ran = true; return { ran: true, exit: 0, out: "" }; });
    await expect(detectLogin(person("teen"), "claude_code")).rejects.toThrow();
    expect(ran).toBe(false);
  });
  test("the detector never stores a login: no credential row appears", async () => {
    __setLoginProbeForTests(async () => ({ ran: true, exit: 0, out: "Logged in using ChatGPT" }));
    await detectLogin(person("adult"), "codex");
    expect(db.select().from(codingCredentials).all()).toEqual([]);
  });
});

describe("usage store", () => {
  const base = { agent: "claude_code" as const, model: "m1", inputTokens: 100, outputTokens: 50, costUsd: 0.25 };
  test("records per worker and session, rolls children up to the parent", () => {
    const p = person("adult");
    recordUsage(p, { ...base, sessionId: "csess-parent1", worker: "claude-code" });
    recordUsage(p, { ...base, sessionId: "csess-child01", parentSessionId: "csess-parent1", worker: "codex", agent: "codex", costUsd: 0.5 });
    recordUsage(p, { ...base, sessionId: "csess-child01", parentSessionId: "csess-parent1", worker: "codex", agent: "codex", costUsd: null });
    const s = usageSummary(p, {});
    expect(s.totals).toMatchObject({ input_tokens: 300, output_tokens: 150 });
    expect(s.totals.cost_usd).toBeCloseTo(0.75);
    const parent = s.sessions.find((x) => x.session_id === "csess-parent1")!;
    expect(parent.own.input_tokens).toBe(100);
    expect(parent.with_children.input_tokens).toBe(300);
    expect(s.sessions.find((x) => x.session_id === "csess-child01")!.with_children.input_tokens).toBe(200);
    expect(s.workers.map((w) => w.worker).sort()).toEqual(["claude-code", "codex"]);
    expect(s.agents.map((a) => a.agent).sort()).toEqual(["claude_code", "codex"]);
  });
  test("a person sees only their own usage", () => {
    const a = person("adult"); const b = person("adult");
    recordUsage(a, { ...base, sessionId: "csess-aaaaaa", worker: "claude-code" });
    expect(usageSummary(b, {}).totals.input_tokens).toBe(0);
  });
  test("a time window keeps only what fits", () => {
    const p = person("adult");
    recordUsage(p, { ...base, sessionId: "csess-aaaaaa", worker: "claude-code", at: "2026-01-01T00:00:00.000Z" });
    recordUsage(p, { ...base, sessionId: "csess-aaaaaa", worker: "claude-code", at: "2026-02-01T00:00:00.000Z" });
    expect(usageSummary(p, { from: "2026-01-15T00:00:00.000Z" }).totals.input_tokens).toBe(100);
  });
  test("bad numbers are refused and a credential in a model name is refused, not stored", () => {
    const p = person("adult");
    expect(recordUsage(p, { ...base, sessionId: "csess-aaaaaa", worker: "local", inputTokens: -1 })).toMatchObject({ ok: false });
    expect(recordUsage(p, { ...base, sessionId: "csess-aaaaaa", worker: "claude-code", model: ANT })).toMatchObject({ ok: false });
    expect(recordUsage(p, { ...base, sessionId: "csess-aaaaaa", worker: "lead" as never })).toMatchObject({ ok: false });
    expect(db.select().from(codingUsage).all()).toEqual([]);
    expect(everything()).not.toContain("TESTONLY");
  });
  test("an external agent's usage for a child or teen is refused; the local coder is not an external agent", () => {
    expect(recordUsage(person("teen"), { ...base, sessionId: "csess-aaaaaa", worker: "local" })).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(recordUsage(person("child"), { ...base, agent: "claude_api", sessionId: "csess-aaaaaa", worker: "local" })).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(recordUsage(person("adult"), { ...base, agent: "local", sessionId: "csess-aaaaaa", worker: "local" })).toMatchObject({ ok: true });
  });
});

describe("limits show only where the agent reported them", () => {
  test("nothing reported means absent, so the meter hides", () => {
    const p = person("adult");
    expect(limitsFor(p)).toEqual({ claude_code: null, codex: null });
  });
  test("a Claude Code statusline reports five_hour and seven_day, either may be missing", () => {
    const p = person("adult");
    recordLimits(p, "claude_code", { rate_limits: { five_hour: { used_percentage: 42, resets_at: 1_900_000_000 } }, token: LOGIN_TOKEN });
    const l = limitsFor(p);
    expect(l.claude_code).toEqual({ five_hour: { used_percent: 42, resets_at: new Date(1_900_000_000_000).toISOString() }, seven_day: null });
    expect(JSON.stringify(l)).not.toContain(LOGIN_TOKEN);
  });
  test("Codex account quotas pass through as windows; junk is ignored", () => {
    const p = person("adult");
    recordLimits(p, "codex", { primary: { used_percent: 10, window_minutes: 300, resets_in_seconds: 60 }, secondary: { used_percent: "x" } });
    expect(limitsFor(p).codex).toMatchObject({ windows: [{ used_percent: 10, window_minutes: 300 }] });
  });
  test("limits are per person and never recorded for a teen", () => {
    const a = person("adult"); const t = person("teen");
    recordLimits(a, "codex", { primary: { used_percent: 10, window_minutes: 300 } });
    expect(limitsFor(person("adult")).codex).toBeNull();
    recordLimits(t, "codex", { primary: { used_percent: 10, window_minutes: 300 } });
    expect(limitsFor(t)).toEqual({ claude_code: null, codex: null });
  });
});

describe("routes", () => {
  let client: TestClient; let actor: { id: string };
  beforeEach(async () => {
    client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true);
  });
  const setRole = (role: string) => { db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id); };
  test("signed out is refused", async () => {
    expect((await new TestClient().get("/api/code/accounts")).status).toBe(401);
    expect((await new TestClient().get("/api/code/accounts/usage")).status).toBe(401);
  });
  test("an adult saves a key, reads status, and no response carries the key", async () => {
    const put = await client.put("/api/code/accounts/anthropic/key", { key: ANT });
    expect(put.status).toBe(200); expect(await put.text()).not.toContain("TESTONLY");
    const get = await client.get("/api/code/accounts"); const text = await get.text();
    expect(get.status).toBe(200); expect(text).not.toContain("TESTONLY");
    expect(JSON.parse(text).agents.find((a: { id: string }) => a.id === "claude_api").state).toBe("ready");
    expect((await client.delete("/api/code/accounts/anthropic/key")).status).toBe(200);
    expect(everything()).not.toContain("TESTONLY");
  });
  test("the person who manages Home turns the Claude API on for themself by saving a key, as signing in does", async () => {
    expect(outsideWorkerAllowed(actor.id, "claude-api")).toBe(false);
    expect((await client.put("/api/code/accounts/openai/key", { key: OAI })).status).toBe(200);
    expect(outsideWorkerAllowed(actor.id, "claude-api")).toBe(false);
    expect((await client.put("/api/code/accounts/anthropic/key", { key: ANT })).status).toBe(200);
    expect(outsideWorkerAllowed(actor.id, "claude-api")).toBe(true);
    expect(outsideWorkerAllowed(actor.id, "claude-code")).toBe(false);
  });
  test("a saved key whose switch is off reads as turned off, not just ready", async () => {
    const turnedOff = async () => ((await (await client.get("/api/code/accounts")).json()) as { agents: { id: string; turned_off?: boolean }[] }).agents.find((a) => a.id === "claude_api")!.turned_off;
    const me = db.select().from(people).where(eq(people.id, actor.id)).get()! as never;
    setValue(me, `person:${actor.id}`, "coding.person.outside_workers", ["claude-api"]); setValue(me, `person:${actor.id}`, "coding.person.outside_workers", []);
    setApiKey(me, "anthropic", ANT);
    expect(await turnedOff()).toBe(true);
    await client.put("/api/code/accounts/anthropic/key", { key: ANT });
    expect(await turnedOff()).toBeUndefined();
  });
  test("so does any other adult who may use coding", async () => {
    setRole("adult");
    expect((await client.put("/api/code/accounts/anthropic/key", { key: ANT })).status).toBe(200);
    expect(outsideWorkerAllowed(actor.id, "claude-api")).toBe(true);
  });
  test("without permission to use coding a key cannot be added", async () => {
    setHouseholdSettingValue("coding.enabled", false);
    expect((await client.put("/api/code/accounts/anthropic/key", { key: ANT })).status).toBe(403);
    expect(db.select().from(codingCredentials).all()).toEqual([]);
  });
  test("a bad key is a 400 that does not echo it", async () => {
    const r = await client.put("/api/code/accounts/anthropic/key", { key: "nope-TESTONLY" });
    expect(r.status).toBe(400); expect(await r.text()).not.toContain("TESTONLY");
  });
  test("a teen and a child get 403 on every account route", async () => {
    for (const role of ["teen", "child"]) {
      setRole(role);
      expect((await client.get("/api/code/accounts")).status).toBe(403);
      expect((await client.put("/api/code/accounts/anthropic/key", { key: ANT })).status).toBe(403);
      expect((await client.post("/api/code/accounts/claude_code/check", {})).status).toBe(403);
      expect((await client.get("/api/code/accounts/usage")).status).toBe(403);
      expect((await client.get("/api/code/accounts/limits")).status).toBe(403);
    }
    expect(db.select().from(codingCredentials).all()).toEqual([]);
  });
  test("usage and limits read back for the adult", async () => {
    recordUsage(actor as never, { agent: "claude_code", model: "m", inputTokens: 5, outputTokens: 6, costUsd: 0.1, sessionId: "csess-aaaaaa", worker: "claude-code" });
    const u = await (await client.get("/api/code/accounts/usage")).json() as { totals: { input_tokens: number } };
    expect(u.totals.input_tokens).toBe(5);
    expect(await (await client.get("/api/code/accounts/limits")).json()).toEqual({ claude_code: null, codex: null });
  });
  test("the login check runs the probe and returns a state only", async () => {
    __setLoginProbeForTests(async () => ({ ran: true, exit: 0, out: JSON.stringify({ loggedIn: true, token: LOGIN_TOKEN }) }));
    const r = await client.post("/api/code/accounts/claude_code/check", {}); const text = await r.text();
    expect(r.status).toBe(200); expect(text).not.toContain(LOGIN_TOKEN); expect(JSON.parse(text).state).toBe("ready");
    expect(everything()).not.toContain(LOGIN_TOKEN);
  });
  test("a person's key is not readable through anyone else's session", async () => {
    await client.put("/api/code/accounts/anthropic/key", { key: ANT });
    const other = person("adult"); expect(apiKeyForRun(other, "anthropic")).toBeNull();
  });
});
