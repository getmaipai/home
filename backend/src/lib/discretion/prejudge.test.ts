import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";
import { prejudgeMemory, recheckDraft, setJudgeCallForTests } from "./prejudge";
import { readOwnLog } from "./log";

const owner = "person-oliver1";
function add(id: string, text: string, over: Record<string, unknown> = {}) {
  db.insert(memoryRecords).values({ id, recordKind: "memory", text, category: "fact", tier: "durable", status: "active", scope: "person", source: "test", importance: 0.5, createdAt: "2027-01-01T00:00:00Z", lastUsedAt: "2027-01-01T00:00:00Z", hlc: "0", sourceKind: "screen", discretion: true, discretionOwner: owner, fadesAt: "2027-01-31T00:00:00Z", ...over } as never).run();
}
const row = (id: string) => db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!;
const answer = (over: Record<string, unknown>) => async () => ({ discretion: false, audience: "anyone", confidence: 0.95, topics: [], reasoning: "ordinary", ...over });
beforeEach(() => resetDb());

describe("discretion prejudge", () => {
  test("learn time: the judge sets the label in the background, held items reach the owner's log", async () => {
    setJudgeCallForTests(answer({}));
    add("mem1-aaaaaa", "Oliver plays Star Harbor");
    await prejudgeMemory("mem1-aaaaaa");
    expect(row("mem1-aaaaaa")).toMatchObject({ discretion: false, audience: "anyone", labelSource: "judge", fadesAt: null });
    setJudgeCallForTests(answer({ discretion: true, reasoning: "A private screen." }));
    add("mem2-bbbbbb", "Oliver read a bank page");
    await prejudgeMemory("mem2-bbbbbb");
    expect(row("mem2-bbbbbb").discretion).toBe(true);
    expect(readOwnLog({ personId: owner, signedIn: true }, owner).map((e) => e.reasoning)).toContain("A private screen.");
    setJudgeCallForTests(null);
  });

  test("a slow or failing judge, and a person's mark, leave the item held", async () => {
    setJudgeCallForTests(() => new Promise(() => {}));
    add("mem3-cccccc", "Lucia rehearsed a speech");
    await prejudgeMemory("mem3-cccccc", 20);
    expect(row("mem3-cccccc").discretion).toBe(true);
    setJudgeCallForTests(answer({}));
    add("mem4-dddddd", "Oliver is angry at a neighbor", { labelSource: "person" });
    await prejudgeMemory("mem4-dddddd");
    expect(row("mem4-dddddd")).toMatchObject({ discretion: true, labelSource: "person" });
    setJudgeCallForTests(null);
  });

  test("speak time: a draft is judged and then gated; slow means hold", async () => {
    const alone = { listeners: [{ class: "household_adult" as const }] };
    setJudgeCallForTests(answer({ audience: "household" }));
    expect((await recheckDraft("What are you playing?", alone)).say).toBe(true);
    setJudgeCallForTests(answer({ discretion: true }));
    expect((await recheckDraft("How was the doctor?", alone)).say).toBe(false);
    setJudgeCallForTests(() => new Promise(() => {}));
    expect((await recheckDraft("What are you playing?", alone)).say).toBe(false);
    setJudgeCallForTests(null);
  });
});
