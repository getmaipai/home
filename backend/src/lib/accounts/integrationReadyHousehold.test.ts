// INTEGRATION-READY-02: the standard reaches household services (Plex), the browser, the Settings row and the reply guard.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";
import { useDefaultScriptedStack } from "../../../tests/stackFixture";
import { createBenchPeople, type BenchPeople } from "../../../scripts/bench/conversationRunner";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext, runTurnNextStream } from "@/lib/turnMachine/turnNext";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { drainStream, withEngine } from "../../../tests/turnMachine/modeHarness";
import { __setMediaDepsForTests } from "@/lib/household/media";
import { PLEX_TOKEN_KEY, PLEX_URL_KEY } from "@/settings/householdServiceKeys";
import { checkEffects, EFFECT_NOTHING_LINES, effectPrompt } from "@/lib/turnMachine/effectClaim";
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import { INTEGRATION_ORDER, hasAccountGap, readinessOf, readinessRows, type ReadyDeps, type ReadyInput } from "./integrationReady";
import { linkAccount } from "./store";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { sessions } from "@/db/schema";
import { accountsRoutes } from "./routes";

db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
  id text primary key not null, person_id text not null references people(id), provider text not null, account text not null,
  label text, auth text not null, verbs text not null, granted_scopes text default '[]' not null, status text not null,
  expires_at text, last_checked_at text, secret_encrypted text not null, created_at text not null, revoked_at text,
  provenance text not null, hlc text not null, updated_at text not null
)`);

const adult: ReadyInput = { actor: { id: "p1", role: "adult" }, band: "adult", surface: "chat", surfaceClass: "written", spoken: false, bare: false };
const child: ReadyInput = { actor: { id: "p2", role: "child" }, band: "child", surface: "chat", surfaceClass: "written", spoken: false, bare: false };
const PLEX = "http://192.168.1.21:32400";

let who: BenchPeople;
beforeEach(() => {
  resetDb();
  db.delete(linkedAccounts).run();
  useDefaultScriptedStack();
  __resetThrottleForTests();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  who = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});
afterEach(() => {
  __setMediaDepsForTests(null);
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

describe("Plex through the household registry gate: the same three states", () => {
  const withPlex = (url: string, token: string) => __setMediaDepsForTests({ setting: (key) => (key === PLEX_URL_KEY ? url : undefined), personSetting: (_id, key) => (key === PLEX_TOKEN_KEY ? token : undefined) });
  test("address and token set: READY, no words", () => {
    withPlex(PLEX, "tok-1");
    const r = readinessOf("media", adult);
    expect(r.state).toBe("READY");
    expect(r.words).toBe("");
  });
  test("no token or no address: NOT_SET_UP with the Settings words", () => {
    withPlex(PLEX, "");
    expect(readinessOf("media", adult).state).toBe("NOT_SET_UP");
    withPlex("", "tok-1");
    const r = readinessOf("media", adult);
    expect(r.state).toBe("NOT_SET_UP");
    expect(r.words).toContain("Settings");
  });
  test("a guest and a spoken turn: NOT_AVAILABLE_FOR_YOU even with Plex linked", () => {
    withPlex(PLEX, "tok-1");
    expect(readinessOf("media", { ...adult, actor: { id: "g", role: "guest" } }).state).toBe("NOT_AVAILABLE_FOR_YOU");
    expect(readinessOf("media", { ...adult, spoken: true, surfaceClass: "spoken" }).state).toBe("NOT_AVAILABLE_FOR_YOU");
  });
});

describe("the browser has a state too", () => {
  const configured = (on: boolean): ReadyDeps => ({ accounts: () => [], browserConfigured: () => on });
  test("adult: READY when the engine is configured, NOT_SET_UP when not; a child is NOT_AVAILABLE_FOR_YOU", () => {
    expect(INTEGRATION_ORDER.at(-1)).toBe("browser");
    expect(readinessOf("browser", adult, configured(true)).state).toBe("READY");
    const off = readinessOf("browser", adult, configured(false));
    expect(off.state).toBe("NOT_SET_UP");
    expect(off.words).toContain("Settings");
    expect(readinessOf("browser", child, configured(true)).state).toBe("NOT_AVAILABLE_FOR_YOU");
  });
});

describe("the Settings row reads the same function", () => {
  test("readinessRows lists every kind in the fixed order with state and words, for one person", () => {
    const rows = readinessRows(adult, { accounts: () => [], household: { smart_home: () => true, photos: () => false, media: () => true }, browserConfigured: () => false });
    expect(rows.map((r) => r.kind)).toEqual([...INTEGRATION_ORDER]);
    expect(rows.find((r) => r.kind === "photos")?.state).toBe("NOT_SET_UP");
    expect(rows.find((r) => r.kind === "media")?.state).toBe("READY");
    expect(rows.find((r) => r.kind === "browser")?.words).toContain("Settings");
    expect(readinessRows(child, { accounts: () => [] }).every((r) => r.state === "NOT_AVAILABLE_FOR_YOU")).toBe(true);
  });
  test("GET /api/accounts/readiness answers the signed-in person's rows; a child sees them all unavailable", async () => {
    const app = new OpenAPIHono();
    app.route("/api/accounts", accountsRoutes);
    const headers = (p: { id: string }) => {
      const token = `session-${p.id}`; const at = new Date().toISOString();
      db.insert(sessions).values({ id: `sess-${p.id}`, personId: p.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run();
      return { cookie: `session=${token}` };
    };
    const res = await app.request("http://localhost/api/accounts/readiness", { headers: headers(who.owner) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: { kind: string; state: string; words: string }[] };
    expect(body.rows.map((r) => r.kind)).toEqual([...INTEGRATION_ORDER]);
    expect(body.rows.find((r) => r.kind === "mail")?.state).toBe("NOT_SET_UP");
    const kid = await app.request("http://localhost/api/accounts/readiness", { headers: headers(who.child) });
    const kidBody = (await kid.json()) as { rows: { state: string }[] };
    expect(kidBody.rows.every((r) => r.state === "NOT_AVAILABLE_FOR_YOU")).toBe(true);
    expect((await app.request("http://localhost/api/accounts/readiness")).status).toBe(401);
  });
});

describe("a reply that claims mail or calendar results with nothing read is caught", () => {
  const judge = (effects: string[]) => async () => JSON.stringify({ effects });
  const read = (packageId: string, action: string): ToolExecutionOutcome => ({ callId: "c", packageId, status: "succeeded", via: "tool_call", args: { action }, at: "2026-12-08T00:00:00.000Z" }) as unknown as ToolExecutionOutcome;
  test("the judge prompt names the two new claims", () => {
    expect(effectPrompt("x")).toContain("found_mail");
    expect(effectPrompt("x")).toContain("found_calendar");
  });
  test("found_mail with no receipt: replaced by the fixed did-not-look line", async () => {
    const out = await checkEffects("I found 3 emails from Dana about Saturday.", [], judge(["found_mail"]));
    expect(out.unbacked).toEqual(["found_mail"]);
    expect(out.text).toBe(EFFECT_NOTHING_LINES.found_mail);
    expect(EFFECT_NOTHING_LINES.found_mail).toBe("I did not look in your mail, so I can't answer from it. Ask me again, or check that Read mail is on in Settings, Profile, Connected accounts.");
  });
  test("a succeeded mail search or read is a receipt; a failed one is not", async () => {
    expect((await checkEffects("I found 3 emails.", [read("mail", "search")], judge(["found_mail"]))).text).toBe("I found 3 emails.");
    const failed = { ...read("mail", "search"), status: "failed" } as ToolExecutionOutcome;
    expect((await checkEffects("I found 3 emails.", [failed], judge(["found_mail"]))).text).toBe(EFFECT_NOTHING_LINES.found_mail);
  });
  test("found_calendar with no receipt is caught; with a calendar list it passes", async () => {
    expect((await checkEffects("You have two events today.", [], judge(["found_calendar"]))).text).toBe("I did not look at your calendar, so I can't answer from it. Ask me again, or check that Read calendar is on in Settings, Profile, Connected accounts.");
    expect((await checkEffects("You have two events today.", [read("calendar", "list")], judge(["found_calendar"]))).text).toBe("You have two events today.");
  });
  test("the old effects behave as before", async () => {
    expect((await checkEffects("Sent it.", [], judge(["sent"]))).text).toBe(EFFECT_NOTHING_LINES.sent);
  });
  test("hasAccountGap: true for an adult with mail or calendar not ready, false for a child and for a fully ready person", () => {
    expect(hasAccountGap(adult, { accounts: () => [] })).toBe(true);
    expect(hasAccountGap(child, { accounts: () => [] })).toBe(false);
  });
  test("end to end: an adult whose mail is linked but never searched, and whose model claims email results, gets the did-not-look line", async () => {
    linkAccount(who.owner.id, { provider: "imap.mail.me.com", account: "marlow@example.com", label: "iCloud", auth: "password", verbs: ["mail_read"], secret: "pw-1", provenance: "Linked in Settings" });
    await withEngine((request) => {
      const text = String(request.messages.at(-1)?.content ?? "");
      return text.includes("You read one reply") ? JSON.stringify({ effects: ["found_mail"] }) : "I found 3 emails from the school about Saturday.";
    }, async () => {
      const result = await runTurnNext(who.owner, "chat", "hello there");
      expect(result.ok && result.kind === "immediate" ? result.value.reply.text : "").toBe(EFFECT_NOTHING_LINES.found_mail);
    });
  });
});
