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
  test("on: an expired mail login is also guarded", async () => {
    setHouseholdSettingValue(INTEGRATIONS_REPLY_GUARD_UNLINKED_KEY, true);
    linkAccount(who.owner.id, { provider: "imap.mail.me.com", account: "marlow@example.com", label: "iCloud", auth: "password", verbs: ["mail_read"], secret: "pw-1", provenance: "Linked in Settings" });
    db.update(linkedAccounts).set({ status: "expired" }).run();
    const text = await run();
    expect(text).toBe(EFFECT_NOTHING_LINES.found_mail);
  });
});
