// PERCEPT-52: a fact heard from a named person lands in that person's own memory, only when we are sure who spoke. Naming opens nothing.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { MIN_SPEAKER_CONFIDENCE, rememberForSpeaker } from "@/lib/perception/personMemory";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

const row = (name: string) => db.select().from(people).where(eq(people.displayName, name)).get()! as PersonRow;
const count = () => db.select().from(memoryRecords).all().length;
const fact = { text: "Marlow takes the early train on Mondays", at: "2026-12-17T10:00:00.000Z" };

beforeEach(() => { resetDb(); });

async function household() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  expect((await client.post("/api/people", { displayName: "Marlow", role: "adult", secret: "adultpin1" })).status).toBe(201);
  return { owner: row("Sage"), marlow: row("Marlow") };
}

test("a sure speaker's fact is written to that person alone", async () => {
  const { marlow } = await household();
  const out = rememberForSpeaker({ personId: marlow.id, confidence: 0.95 }, null, fact);
  expect(out.written).toBe(true);
  const rows = db.select().from(memoryRecords).all();
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows[0])).toContain(marlow.id);
});

test("an unsure, unknown or missing speaker writes nothing", async () => {
  const { marlow } = await household();
  for (const speaker of [{ personId: marlow.id, confidence: MIN_SPEAKER_CONFIDENCE - 0.01 }, { personId: marlow.id, confidence: Number.NaN }, { personId: "person-nobody", confidence: 0.99 }, { personId: null, confidence: 0.99 }, null]) {
    expect(rememberForSpeaker(speaker, null, fact).written).toBe(false);
  }
  expect(count()).toBe(0);
});

test("the answer never carries anyone's memories", async () => {
  const { marlow } = await household();
  rememberForSpeaker({ personId: marlow.id, confidence: 0.95 }, null, fact);
  const out = rememberForSpeaker({ personId: marlow.id, confidence: 0.95 }, null, { ...fact, text: "Marlow likes pears" });
  expect(Object.keys(out)).toEqual(["written"]);
});
