import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";
import { useDefaultScriptedStack } from "../../../tests/stackFixture";
import { createBenchPeople, type BenchPeople } from "../../../scripts/bench/conversationRunner";
import { list, recall, remember } from "@/lib/memory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { NEVER_KEPT_MESSAGE } from "./integration";

let people: BenchPeople;
beforeEach(() => { resetDb(); useDefaultScriptedStack(); people = createBenchPeople(); });
const add = (text: string, extra: Record<string, unknown> = {}) =>
  remember(people.owner, { text, category: "fact", tier: "durable", importance: 0.9, scope: "person", person: people.owner.id, source: "test", ...extra } as Parameters<typeof remember>[1]);
const visible = () => list(people.owner, { selfOnly: true, scopes: ["person"] }).map((r) => r.text);

describe("discretion write guard and read gate", () => {
  test("write guard and read gate", () => {
    // Off by default: nothing changes, even for a witnessed record or a password.
    const off = add("Oliver plays Star Harbor", { source_kind: "screen" });
    expect(off.ok).toBe(true);
    expect(visible()).toContain("Oliver plays Star Harbor");
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.text, "Oliver plays Star Harbor")).get()?.discretion ?? null).toBeNull();

    expect(setHouseholdSettingValue("discretion.enabled", true).ok).toBe(true);
    // A password is never kept, and the refusal says what to do.
    const pw = add("The alarm code is 4471");
    expect(pw.ok).toBe(false);
    if (!pw.ok) expect(pw.error).toBe(NEVER_KEPT_MESSAGE);
    // A witnessed item is held until judged: written, labeled, and absent from every read.
    const held = add("Oliver watched a ballgame on his laptop", { source_kind: "witnessed" });
    expect(held.ok).toBe(true);
    const row = db.select().from(memoryRecords).where(eq(memoryRecords.text, "Oliver watched a ballgame on his laptop")).get()!;
    expect(row.discretion).toBe(true);
    expect(row.sourceKind).toBe("witnessed");
    expect(row.discretionOwner).toBe(people.owner.id);
    expect(row.fadesAt).not.toBeNull();
    expect(visible()).not.toContain("Oliver watched a ballgame on his laptop");
    expect(recall(people.owner, "ballgame laptop", { selfOnly: true, bumpUsage: false }).map((m) => m.record.text)).not.toContain("Oliver watched a ballgame on his laptop");
    // A told ordinary item is read as usual.
    expect(add("Oliver likes pancakes", { source_kind: "told" }).ok).toBe(true);
    expect(visible()).toContain("Oliver likes pancakes");
    setHouseholdSettingValue("discretion.enabled", false);
    expect(visible()).toContain("Oliver watched a ballgame on his laptop");
  });
});
