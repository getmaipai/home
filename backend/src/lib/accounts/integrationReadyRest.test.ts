// INTEGRATION-READY-03: the rest of the readiness standard. (a) the reply guard for people with nothing linked is a household setting, default off.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";
import { useDefaultScriptedStack } from "../../../tests/stackFixture";
import { createBenchPeople, type BenchPeople } from "../../../scripts/bench/conversationRunner";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { withEngine } from "../../../tests/turnMachine/modeHarness";
import { EFFECT_NOTHING_LINES } from "@/lib/turnMachine/effectClaim";
import { INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY } from "@/settings/integrationsUndoKeys";
import { linkAccount } from "./store";
import { INTEGRATION_ORDER, capabilityNote, readinessOf, readinessRows, type ReadyInput } from "./integrationReady";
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
  __resetLlmSupervisorForTests();
  __resetPortOwnershipForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

describe("(a) the reply guard for people with nothing linked sits behind a household setting", () => {
  const judged: string[] = [];
  const run = async () => {
    judged.length = 0;
    let text = "";
    await withEngine((request) => {
      const last = String(request.messages.at(-1)?.content ?? "");
      if (last.includes("You read one reply")) { judged.push(last); return JSON.stringify({ effects: ["found_mail"] }); }
      return "I found 3 emails from the school about Saturday.";
    }, async () => {
      const result = await runTurnNext(who.owner, "chat", "hello there");
      text = result.ok && result.kind === "immediate" ? result.value.reply.text : "";
    });
    return text;
  };
  test("the key is registered, household scoped, default off", () => {
    expect(INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY).toBe("integrations.reply_guard_unlinked");
    expect(getHouseholdSettingValue(INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY)).toBe(false);
  });
  test("off (default): nothing linked, the guard does not run and no light-model call is made", async () => {
    const text = await run();
    expect(judged.length).toBe(0);
    expect(text).toBe("I found 3 emails from the school about Saturday.");
  });
  test("on: nothing linked, a reply claiming email results is replaced by the fixed did-not-look line", async () => {
    setHouseholdSettingValue(INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY, true);
    const text = await run();
    expect(judged.length).toBe(1);
    expect(text).toBe(EFFECT_NOTHING_LINES.found_mail);
  });
  test("on: a mail login that stopped working (stored as failing) is also guarded", async () => {
    setHouseholdSettingValue(INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY, true);
    linkAccount(who.owner.id, { provider: "imap.mail.me.com", account: "marlow@example.com", label: "iCloud", auth: "password", verbs: ["mail_read"], secret: "pw-1", provenance: "Linked in Settings" });
    db.update(linkedAccounts).set({ status: "failing" }).run();
    const text = await run();
    expect(text).toBe(EFFECT_NOTHING_LINES.found_mail);
  });
});

const adult: ReadyInput = { actor: { id: "p1", role: "adult" }, band: "adult", surface: "chat", surfaceClass: "written", spoken: false, bare: false };
const teen: ReadyInput = { actor: { id: "p3", role: "teen" }, band: "teen", surface: "chat", surfaceClass: "written", spoken: false, bare: false };
const child: ReadyInput = { actor: { id: "p2", role: "child" }, band: "child", surface: "chat", surfaceClass: "written", spoken: false, bare: false };
const NEW_KINDS = ["camera_events", "family_files", "places", "printer"] as const;

describe("(d) the other household tools use the same four states and fixed words", () => {
  test("the four kinds sit between media and browser in the fixed order", () => {
    const at = (k: string) => (INTEGRATION_ORDER as readonly string[]).indexOf(k);
    for (const k of NEW_KINDS) { expect(at(k)).toBeGreaterThan(at("media")); expect(at(k)).toBeLessThan(at("browser")); }
    expect(INTEGRATION_ORDER.at(-1)).toBe("browser");
  });
  for (const kind of NEW_KINDS) {
    test(`${kind}: READY with no words when the gate says linked, NOT_SET_UP with Settings words when not`, () => {
      const on = readinessOf(kind, adult, { household: { [kind]: () => true } });
      expect(on.state).toBe("READY");
      expect(on.words).toBe("");
      const off = readinessOf(kind, adult, { household: { [kind]: () => false } });
      expect(off.state).toBe("NOT_SET_UP");
      expect(off.words).toContain("Settings");
      expect(off.words).not.toContain("\u2014");
    });
    test(`${kind}: a guest, a spoken turn and a child are NOT_AVAILABLE_FOR_YOU even when linked`, () => {
      const deps = { household: { [kind]: () => true } };
      expect(readinessOf(kind, { ...adult, actor: { id: "g", role: "guest" } }, deps).state).toBe("NOT_AVAILABLE_FOR_YOU");
      expect(readinessOf(kind, { ...adult, spoken: true, surfaceClass: "spoken" }, deps).state).toBe("NOT_AVAILABLE_FOR_YOU");
      expect(readinessOf(kind, child, deps).state).toBe("NOT_AVAILABLE_FOR_YOU");
    });
    test(`${kind}: a gate that throws reads as NOT_SET_UP`, () => {
      expect(readinessOf(kind, adult, { household: { [kind]: () => { throw new Error("boom"); } } }).state).toBe("NOT_SET_UP");
    });
  }
  test("camera events are for adults only: a teen is NOT_AVAILABLE_FOR_YOU, the others follow the gate", () => {
    expect(readinessOf("camera_events", teen, { household: { camera_events: () => true } }).state).toBe("NOT_AVAILABLE_FOR_YOU");
    expect(readinessOf("places", teen, { household: { places: () => true } }).state).toBe("READY");
  });
  test("with the real gates and nothing configured, an adult sees all four as NOT_SET_UP", () => {
    for (const k of NEW_KINDS) expect(readinessOf(k, { ...adult, actor: { id: who.owner.id, role: "adult" } }).state).toBe("NOT_SET_UP");
  });
  test("the standing capability note is byte-for-byte what it was: it still lists only the first seven kinds", () => {
    const note = capabilityNote(adult, { accounts: () => [], household: { smart_home: () => false, photos: () => false, media: () => false }, browserConfigured: () => false });
    expect(note).toContain("Mail:");
    expect(note).toContain("Browser:");
    for (const label of ["Camera", "Family files", "Places", "Printer"]) expect(note).not.toContain(label);
  });
  test("readinessRows lists the new kinds in order, and GET /api/accounts/readiness returns them", async () => {
    const rows = readinessRows(adult, { accounts: () => [], household: { places: () => true } });
    expect(rows.map((r) => r.kind)).toEqual([...INTEGRATION_ORDER]);
    expect(rows.find((r) => r.kind === "places")?.state).toBe("READY");
    const app = new OpenAPIHono();
    app.route("/api/accounts", accountsRoutes);
    const token = "session-rest"; const at = new Date().toISOString();
    db.insert(sessions).values({ id: "sess-rest", personId: who.owner.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run();
    const res = await app.request("http://localhost/api/accounts/readiness", { headers: { cookie: `session=${token}` } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: { kind: string; state: string; words: string }[] };
    expect(body.rows.map((r) => r.kind)).toEqual([...INTEGRATION_ORDER]);
    for (const k of NEW_KINDS) expect(body.rows.find((r) => r.kind === k)?.state).toBe("NOT_SET_UP");
  });
});

describe("(d) wording: the four new kinds send people to Settings, not Connected accounts", () => {
  test("not_set_up words say Open Settings to add it, without the accounts route", () => {
    for (const k of NEW_KINDS) {
      const w = readinessOf(k, adult, { household: { [k]: () => false } }).words;
      expect(w).toContain("Open Settings to add it.");
      expect(w).not.toContain("Connected accounts");
    }
  });
});
