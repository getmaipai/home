import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resetDb } from "../../../tests/reset-db";
import { useDefaultScriptedStack } from "../../../tests/stackFixture";
import { createBenchPeople, type BenchPeople } from "../../../scripts/bench/conversationRunner";
import { list, recall, remember } from "@/lib/memory";
import { buildProfileCard } from "@/lib/memoryProfile";
import { setHouseholdSettingValue } from "@/lib/settings";
import { answerKnowAboutMe } from "./knowAboutMe";
import { mayDisclose } from "./gate";

let people: BenchPeople;
beforeEach(() => { resetDb(); useDefaultScriptedStack(); people = createBenchPeople(); setHouseholdSettingValue("discretion.enabled", true); });
const add = (text: string, extra: Record<string, unknown> = {}) =>
  remember(people.owner, { text, category: "fact", tier: "durable", importance: 0.95, pinned: true, scope: "person", person: people.owner.id, source: "test", ...extra } as Parameters<typeof remember>[1]);

const SECRET = "Oliver was watching adult videos on his laptop";
const SRC = join(import.meta.dir, "..");
// Every read that feeds speech, a model's context, a notice or a page goes through the one held-record filter.
const GATED_READERS = ["memory.ts", "memoryProfile.ts", "conversationOpening.ts", "openLoops.ts", "memoryFollowThrough.ts"];

describe("discretion channels", () => {
  test("every channel uses the one gate", () => {
    for (const f of GATED_READERS) expect(readFileSync(join(SRC, f), "utf8"), f).toMatch(/isHeldRecord|notHeldSql/);
    expect(add(SECRET, { source_kind: "screen" }).ok).toBe(true);
    expect(add("Oliver likes pancakes", { source_kind: "told" }).ok).toBe(true);
    // chat and voice context (recall), the People and Memory pages (list), the profile card the model reads
    expect(list(people.owner, { selfOnly: true, scopes: ["person"] }).map((r) => r.text)).not.toContain(SECRET);
    expect(recall(people.owner, "adult videos laptop", { selfOnly: true, bumpUsage: false }).map((m) => m.record.text)).not.toContain(SECRET);
    const card = JSON.stringify(buildProfileCard({ id: people.owner.id, displayName: people.owner.displayName }));
    expect(card).not.toContain("adult videos");
    // "what do you know about me" never reads a held item, and always ends with the log line
    const a = answerKnowAboutMe([{ text: SECRET, sourceKind: "screen", discretion: true }, { text: "Oliver likes pancakes", sourceKind: "told", discretion: false, audience: "household" }], { listeners: [{ class: "household_adult" }] }, people.owner.id);
    expect(a.text).not.toContain("adult videos");
    expect(mayDisclose({ text: SECRET, sourceKind: "screen", discretion: true }, { listeners: [{ class: "household_adult" }] }, "volunteer", { surface: "notification" }).say).toBe(false);
  });
});
