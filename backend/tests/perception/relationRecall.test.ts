// PM-R3: what a person told the robot about who someone is to them comes back to that person only. Synthetic data only.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { recordSpokenRelation } from "@/lib/perception/relations";
import { relationPhrases } from "@/lib/perception/relationRecall";
import type { PersonRow } from "@/types";

let owner: PersonRow;
let sam: PersonRow;
let other: PersonRow;

beforeEach(async () => {
  resetDb();
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const add = async (displayName: string, role: string) => db.select().from(people).where(eq(people.id, ((await (await client.post("/api/people", { displayName, role, secret: "adultpin1" })).json()) as { id: string }).id)).get()! as PersonRow;
  sam = await add("Sam", "adult");
  other = await add("Marlow", "adult");
});

describe("relationPhrases", () => {
  test("says the word the speaker used", () => {
    recordSpokenRelation({ speaker: owner, named: sam, relation: "sister" });
    expect(relationPhrases(owner, [sam.id])).toEqual(["Sam is your sister."]);
  });
  test("a mom reads as a mom, not as a child", () => {
    recordSpokenRelation({ speaker: owner, named: sam, relation: "mom" });
    expect(relationPhrases(owner, [sam.id])).toEqual(["Sam is your mom."]);
  });
  test("nobody else is told, not another adult and not an admin who is not the speaker", () => {
    recordSpokenRelation({ speaker: other, named: sam, relation: "friend" });
    expect(relationPhrases(owner, [sam.id])).toEqual([]);
    expect(relationPhrases(other, [sam.id])).toEqual(["Sam is your friend."]);
  });
  test("a person with no relation and an unknown id give nothing", () => {
    expect(relationPhrases(owner, [sam.id, "person-unknown"])).toEqual([]);
  });
  test("an inferred edge is never said as fact", () => {
    recordSpokenRelation({ speaker: owner, named: sam, relation: "sister" });
    const { relationships } = require("@/db/schema") as typeof import("@/db/schema");
    db.update(relationships).set({ source: "inferred", statedByPersonId: null, confidence: 0.5 }).run();
    expect(relationPhrases(owner, [sam.id])).toEqual([]);
  });
});
