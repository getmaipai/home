import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { createGrant } from "@/lib/grants";
import { setHouseholdSettingValue, __resetSettingsCacheForTests } from "@/lib/settings";
import { currentBlockViewer } from "@/lib/blocklists/blockViewer";
import { householdSearch } from "@/lib/packageHost";
import { __resetMentionLookupForTests, mentionLookupPrompt, scheduleMentionLookup, setMentionLookupJudgeForTests, setMentionLookupSearchForTests } from "@/lib/learning/mentionLookup";

afterAll(() => { process.env.MAIPAI_MENTION_LOOKUP = "off"; });
beforeEach(() => { delete process.env.MAIPAI_MENTION_LOOKUP; resetDb(); __resetMentionLookupForTests(); setHouseholdSettingValue("chat.mention_lookup", true); __resetSettingsCacheForTests(); });

async function owner() {
  await new TestClient().post("/api/auth/setup", { displayName: "Lookup Tester", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Lookup Tester")).get()!;
}
const line = { text: "I was watching Moon Garden", turnId: "t1", conversationId: "c1", temporary: false, crisis: false, spoken: true };

describe("background lookup gates", () => {
  test("what was found for one speaker is not told to another in the same conversation", async () => {
    const actor = await owner();
    setMentionLookupJudgeForTests(async () => '{"title":"Moon Garden","kind":"screen"}');
    setMentionLookupSearchForTests(async () => ({ rows: [{ title: "Moon Garden", url: "https://example.test/m", snippet: "A film." }] }));
    scheduleMentionLookup({ actor, band: "adult", ...line });
    await Bun.sleep(30);
    expect(mentionLookupPrompt(false, "c1", actor.id, "adult")).toContain("Moon Garden");
    expect(mentionLookupPrompt(false, "c1", actor.id, "child")).toBe("");
    expect(mentionLookupPrompt(false, "c1", "someone-else", "adult")).toBe("");
  });

  test("a person denied web search gets no background lookup", async () => {
    const actor = await owner();
    expect(createGrant({ id: actor.id, role: "owner" }, { person: actor.id, action: "use:websearch", effect: "deny" }).ok).toBe(true);
    let searched = 0;
    setMentionLookupJudgeForTests(async () => '{"title":"Moon Garden","kind":"screen"}');
    setMentionLookupSearchForTests(async () => { searched += 1; return { rows: [] }; });
    scheduleMentionLookup({ actor, band: "adult", ...line });
    await Bun.sleep(30);
    expect(searched).toBe(0);
  });

  test("the household search checks site blocks as the person searching", async () => {
    const actor = await owner();
    setHouseholdSettingValue("search.searxng_url", "http://127.0.0.1:9");
    __resetSettingsCacheForTests();
    const real = globalThis.fetch;
    const viewers: Array<string | undefined> = [];
    globalThis.fetch = (async () => { viewers.push(currentBlockViewer()); return new Response(JSON.stringify({ results: [] }), { headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
    try {
      await householdSearch({ actor, args: { query: "moon garden film" }, webOnly: true, runtime: { band: "adult" } }).catch(() => null);
    } finally {
      globalThis.fetch = real;
    }
    expect(viewers.length).toBeGreaterThan(0);
    expect(viewers.every((v) => v === actor.id)).toBe(true);
  });
});
