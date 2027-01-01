// GET /api/code/workers/claude-code/options: the models and effort levels the person's own Claude Code offers, read from the program itself
// (a stand-in adapter replays a recording of the real one), in the same shape as the Codex options route. The picker needs it before any session exists.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetLimitsForTests, recordLimits } from "@/lib/codingAccounts";
import { setOutsideCredentialCheck, setOutsidePolicyCheck } from "@/lib/codingOutside";
import { createCodingSession, workerChoiceOf } from "@/lib/codingSessions";
import { registerCodingAgent } from "@/lib/codingTurns";
import { fakeAgent } from "./codingFakes";
import { personHomeFor } from "@/lib/codingPersonHome";
import { __resetClaudeOffersForTests, readClaudeOffer } from "@/lib/codingWorkers/claudeCodeOffer";
import { __setClaudeOfferSourceForTests } from "@/routes/codingClaudeCode";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, startRig } from "./codingRig";
import { REPLAY, fixturePath, useTestHomes, type Fixture } from "./codingClaudeCodeHarness";

const URL = "/api/code/workers/claude-code/options";
let base: ReturnType<typeof startRig>; let client: TestClient; let sage: PersonRow; let log: string; let cwd: string;
const source = (fixture: Fixture) => ({ cwd, launch: () => ({ cmd: process.execPath, args: [REPLAY, fixturePath(fixture)], env: { REPLAY_LOG: log, REPLAY_PID: `${log}.pid`, REPLAY_ENV: `${log}.env` } }) });
const lines = (file: string): any[] => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

beforeEach(async () => {
  base = startRig(); useTestHomes(); __resetClaudeOffersForTests();
  client = new TestClient(); await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  log = join(mkdtempSync(join(tmpdir(), "claude-offer-")), "sent.ndjson"); cwd = mkdtempSync(join(tmpdir(), "claude-offer-cwd-"));
  setOutsideCredentialCheck(() => true); __setClaudeOfferSourceForTests(source("start"));
});
afterEach(() => { __setClaudeOfferSourceForTests(null); setOutsideCredentialCheck(null); setOutsidePolicyCheck(null); __resetClaudeOffersForTests(); base.restore(); });

describe("Claude Code options route", () => {
  test("every window the program reported is answered, 5 hour and weekly each with its reset time", async () => {
    __resetLimitsForTests();
    const at = Math.floor(Date.now() / 1000) + 3600;
    recordLimits(sage, "claude_code", { rate_limits: { five_hour: { used_percentage: 100, resets_at: at }, seven_day: { used_percentage: 20, resets_at: at + 86400 } } });
    const limits = ((await (await client.get(URL)).json()) as any).limits;
    expect(limits.windows.map((w: any) => [w.window, w.used_percent, w.window_minutes])).toEqual([["five_hour", 100, 300], ["seven_day", 20, 10080]]);
    expect(limits.windows[0].resets_at).toBe(new Date(at * 1000).toISOString());
    expect(limits.exhausted).toBe(true);
    __resetLimitsForTests();
  });

  test("answers the program's own models and effort levels, with what is selected, and sends no prompt", async () => {
    const res = await client.get(URL);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.state).toBe("ready"); expect(body.line).toBeNull();
    // The recording's own list, not one kept in Home.
    expect(body.models.map((m: any) => m.id)).toEqual(expect.arrayContaining(["default", "opus", "sonnet", "haiku"]));
    expect(body.models.find((m: any) => m.id === "haiku")).toEqual({ id: "haiku", name: "Haiku 5.5", description: "Fastest for quick answers" });
    expect(body.efforts.map((e: any) => e.id)).toEqual(expect.arrayContaining(["low", "medium"]));
    expect(body.efforts.find((e: any) => e.id === "low")).toEqual({ id: "low", name: "Low" });
    expect(body.current).toEqual({ model: "sonnet", effort: "medium" });
    expect(body).toHaveProperty("limits");
    const methods = lines(log).map((l) => l.method).filter(Boolean);
    expect(methods).toContain("session/new"); expect(methods).not.toContain("session/prompt");
  });

  test("the program runs in the asking person's own config home, with no key or token of the hub's", async () => {
    await client.get(URL);
    const started = lines(`${log}.env`);
    expect(started.length).toBe(1);
    expect(started[0].CLAUDE_CONFIG_DIR).toBe(personHomeFor(sage.id, "claude-code"));
    expect(started[0].secrets).toEqual([]);
  });

  test("a second ask is answered from memory; fresh=1 reads the program again", async () => {
    await client.get(URL); await client.get(URL);
    expect(lines(`${log}.env`).length).toBe(1);
    expect((await client.get(`${URL}?fresh=1`)).status).toBe(200);
    expect(lines(`${log}.env`).length).toBe(2);
  });

  test("a person who has not connected their own account is refused with the setup line, and no program starts", async () => {
    setOutsideCredentialCheck(() => false);
    const res = await client.get(URL);
    expect(res.status).toBe(403); expect(String(((await res.json()) as any).error)).toMatch(/connect|set up|sign in/i);
    expect(lines(`${log}.env`).length).toBe(0);
  });

  test("a person the admin has not turned Claude Code on for is refused, and no program starts", async () => {
    setOutsidePolicyCheck(() => "Claude Code is not turned on for you.");
    const res = await client.get(URL);
    expect(res.status).toBe(403); expect(((await res.json()) as any).error).toBe("Claude Code is not turned on for you.");
    expect(lines(`${log}.env`).length).toBe(0);
  });

  test("the model the composer sends mid-chat is kept for the next message", async () => {
    registerCodingAgent("claude-code", fakeAgent().agent);
    const session = createCodingSession(sage, input({ worker: "claude-code" }));
    const res = await client.put(`/api/code/workers/claude-code/sessions/${session.id}/choice`, { model: "opus" });
    expect(res.status).toBe(200);
    expect(workerChoiceOf(session.id).model_id).toBe("opus");
  });

  test("a child is refused", async () => {
    db.update(people).set({ role: "child", controls: null }).where(eq(people.id, sage.id)).run(); invalidateSessionCacheForPerson(sage.id);
    const res = await client.get(URL);
    expect(res.status).toBe(403); expect(lines(`${log}.env`).length).toBe(0);
  });

  test("a program that is not installed answers a state and a line that says what to do, not an error", async () => {
    const offer = await readClaudeOffer(sage.id, { cwd, installedVersion: () => null });
    expect(offer.state).toBe("not_installed"); expect(offer.line).toMatch(/\w/); expect(offer.models).toEqual([]);
    __resetClaudeOffersForTests();
    const wrong = await readClaudeOffer(sage.id, { cwd, installedVersion: () => "0.0.1" });
    expect(["wrong_version", "not_installed"]).toContain(wrong.state);
  });

  test("a program that does not answer gives not_responding with a plain line", async () => {
    const offer = await readClaudeOffer(sage.id, { cwd, launch: () => ({ cmd: process.execPath, args: ["-e", "setTimeout(()=>{}, 60000)"] }), timeoutMs: 400 });
    expect(offer.state).toBe("not_responding"); expect(offer.line).toMatch(/try again/i);
  });
});
