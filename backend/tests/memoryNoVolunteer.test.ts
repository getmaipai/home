// MEM-10: a companion does not volunteer a household member's name or facts
// until the person brings them up. Exercised through contextNode(), the
// step that assembles what reaches the model (tests/companionBackgroundMemory.test.ts's pattern).
import { describe, expect, test, beforeEach } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople, insertBenchPerson, type BenchPeople } from "../scripts/bench/conversationRunner";
import { createConversation } from "@/lib/conversationHistory";
import { remember, embedMemoryRecordSafely } from "@/lib/memory";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { ensurePersonEntity } from "@/lib/subjects";
import { createRelationship } from "@/lib/relationships";
import { setHouseholdSettingValue } from "@/lib/settings";
import { withoutQuoted } from "@/lib/turnMachine/nodes/noVolunteer";
import type { TurnState } from "@/lib/turnMachine/contract";
import type { PersonRow } from "@/types";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";

const OWN = "Sage likes the cooking recipes with lots of garlic for dinner";
const IRIS_FACT = "Iris has a birthday on March 9 and likes cooking recipes with lemon for dinner";
const JUNIPER_FACT = "Juniper has a private dentist appointment and dislikes cooking recipes for dinner";
const HOUSE = "The house rule is that cooking recipes for dinner go on the shared calendar";

let people: BenchPeople;
let iris: PersonRow;
let juniper: PersonRow;
let chat: string;

async function seed(text: string, input: Partial<Parameters<typeof remember>[1]>): Promise<string> {
  const made = remember(people.owner, { text, category: "fact", tier: "durable", importance: 0.9, source: "api:test", ...input } as Parameters<typeof remember>[1]);
  if (!made.ok) throw new Error(`setup failed: ${made.error}`);
  await embedMemoryRecordSafely(made.value.id, text);
  return made.value.id;
}

async function shown(utterance: string): Promise<string> {
  const state = withTurnDefaults({ actor: people.owner, surface: "chat", conversationId: chat } as TurnState);
  const { output } = await contextNode(state, { utterance }, new AbortController().signal);
  return output.items.filter((i) => i.source === "memory" || i.source === "profile" || i.source === "episode").map((i) => `${i.text}`).join("\n");
}

beforeEach(async () => {
  resetDb();
  useDefaultScriptedStack();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  iris = insertBenchPerson("Iris", "adult");
  juniper = insertBenchPerson("Juniper", "adult");
  const c = createConversation(people.owner, {});
  if (!c.ok) throw new Error("setup failed");
  chat = c.value.id;
  const irisEntity = ensurePersonEntity({ id: iris.id, displayName: "Iris" });
  const juniperEntity = ensurePersonEntity({ id: juniper.id, displayName: "Juniper" });
  if (!irisEntity.ok || !juniperEntity.ok) throw new Error("setup failed");
  await seed(OWN, { scope: "person", person: people.owner.id });
  await seed(HOUSE, { scope: "household" });
  await seed(IRIS_FACT, { scope: "household", subject_id: irisEntity.value!.id });
  await seed(JUNIPER_FACT, { scope: "household", subject_id: juniperEntity.value!.id });
});

describe("MEM-10: no volunteering of household members", () => {
  test("a neutral turn carries no other member's name or facts, but the speaker's own and the household's", async () => {
    const text = await shown("what cooking recipes for dinner go on the shared calendar tonight");
    expect(text).toContain("garlic");
    expect(text).toContain("shared calendar");
    for (const word of ["Iris", "Juniper", "March 9", "dentist"]) expect(text).not.toContain(word);
  });

  test("naming one person unlocks only that person", async () => {
    const text = await shown("what cooking recipes for dinner would Iris like");
    expect(text).toContain("Iris has a birthday");
    expect(text).not.toContain("Juniper");
  });

  test("a relationship word resolves through the stored relationship edge", async () => {
    const self = ensurePersonEntity({ id: people.owner.id, displayName: "Sage" });
    const irisE = ensurePersonEntity({ id: iris.id, displayName: "Iris" });
    if (!self.ok || !irisE.ok) throw new Error("setup failed");
    const made = createRelationship(people.owner, { type: "partner_of", from_id: self.value!.id, to_id: irisE.value!.id, scope: "household", source: "stated", stated_by_person_id: people.owner.id } as never);
    if (!made.ok) throw new Error(`setup failed: ${made.error}`);
    const text = await shown("what cooking recipes for dinner would my wife like for her birthday with lemon");
    expect(text).toContain("Iris has a birthday");
    expect(text).not.toContain("Juniper");
  });

  test("a relationship word with no stored edge unlocks nobody (documented gap)", async () => {
    const text = await shown("what cooking recipes for dinner would my wife like for her birthday with lemon");
    expect(text).not.toContain("Iris");
    expect(text).not.toContain("Juniper");
  });

  test("a household-wide ask unlocks everyone", async () => {
    const text = await shown("who is home, and what cooking recipes for dinner suit everyone");
    expect(text).toContain("Iris has a birthday");
    expect(text).toContain("Juniper has a private");
  });

  test("a name inside quoted pasted text does not unlock", async () => {
    const text = await shown("> Iris and Juniper won the web contest\n```\nJuniper\n```\nwhat cooking recipes should I make for dinner tonight");
    expect(text).not.toContain("Iris");
    expect(text).not.toContain("Juniper");
    expect(withoutQuoted("> Iris\nhello")).toBe("hello");
  });
});
