// PM-R1: "this is my sister Sam" keeps the relation, and the relation is stored as a stated, person-scoped relationship. Synthetic data only.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, relationships } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { hearForMeeting } from "@/lib/perception/meetVoice";
import { parseNaming } from "@/lib/perception/naming";
import { recordSpokenRelation } from "@/lib/perception/relations";
import { setHouseholdSettingValue, __resetSettingsCacheForTests } from "@/lib/settings";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

const vec = (hot: number) => Array.from({ length: 192 }, (_, i) => (i === hot ? 1 : 0));

let owner: PersonRow;
let sam: PersonRow;

beforeEach(async () => {
  resetDb();
  __setStackClientForTests({ speakerEmbedding: async () => ({ data: { model_id: "nemo-titanet-small-v1", dim: 192, embedding: vec(0) }, identity: null }) } as never);
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
  __resetSettingsCacheForTests();
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  expect(hearForMeeting({ text: "My name is Sam.", embedding: vec(7), actor: owner, companion: null })).toEqual({ kind: "learned", name: "Sam" });
  sam = db.select().from(people).where(eq(people.displayName, "Sam")).get()! as PersonRow;
});
afterEach(() => { __resetStackEngineForTests(); __setStackClientForTests(null); });

const live = () => db.select().from(relationships).all().filter((row) => row.deletedAt === null);

describe("parseNaming keeps the relation", () => {
  test("'this is my sister Sam' gives the name and the relation", () => {
    expect(parseNaming("This is my sister Sam.")).toEqual({ kind: "name", name: "Sam", relation: "sister" });
  });
  test("'this is Sam' has no relation", () => {
    expect(parseNaming("This is Sam.")).toEqual({ kind: "name", name: "Sam" });
  });
});

describe("recordSpokenRelation", () => {
  test("a sister is one stated, person-scoped sibling_of pair", () => {
    expect(recordSpokenRelation({ speaker: owner, named: sam, relation: "sister" })).toEqual({ ok: true });
    const rows = live();
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (const row of rows) {
      expect(row.type).toBe("sibling_of");
      expect(row.source).toBe("stated");
      expect(row.statedByPersonId).toBe(owner.id);
      expect(row.scope).toBe("person");
      expect(row.person).toBe(owner.id);
    }
  });
  test("saying it twice stores nothing new", () => {
    recordSpokenRelation({ speaker: owner, named: sam, relation: "sister" });
    const first = live().length;
    expect(recordSpokenRelation({ speaker: owner, named: sam, relation: "sister" })).toEqual({ ok: true });
    expect(live().length).toBe(first);
  });
  test("a mom is a parent_of edge from her to the speaker", () => {
    expect(recordSpokenRelation({ speaker: owner, named: sam, relation: "mom" })).toEqual({ ok: true });
    expect(live().some((row) => row.type === "parent_of")).toBe(true);
  });
  test("a neighbor has no relative type and stores nothing", () => {
    const result = recordSpokenRelation({ speaker: owner, named: sam, relation: "neighbor" });
    expect(result.ok).toBe(false);
    expect(live()).toEqual([]);
  });
});
