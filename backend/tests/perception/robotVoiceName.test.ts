// PERCEPT-48 (ROBOT-VOICE-ID-01): name an enrolled, opted-in speaker by voice. Naming only; the age band never changes.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { enrollVoiceSample } from "@/lib/biometricPrints";
import { nameVoice } from "@/lib/perception/robotVoiceName";
import { setValue } from "@/lib/settings";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

const vec = (...hot: [number, number][]) => { const v = new Array(192).fill(0); for (const [i, x] of hot) v[i] = x; return v as number[]; };
const row = (name: string) => db.select().from(people).where(eq(people.displayName, name)).get()! as PersonRow;
const optIn = (owner: PersonRow, who: PersonRow, on: boolean) => expect(setValue(who, `person:${who.id}`, "person.voice.match", on).ok).toBe(true);
const enrollVoice = (who: PersonRow, on: boolean) => db.insert(settingsValues).values({ scope: `person:${who.id}`, key: "person.voice_print.enrollment", value: JSON.stringify(on), hlc: "00000000000000000000000000", source: "test", setBy: null, updatedAt: new Date().toISOString() }).run();

beforeEach(() => { resetDb(); });

async function household() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = row("Sage");
  for (const [name, role] of [["Marlow", "adult"], ["Juniper", "adult"]] as const) {
    expect((await client.post("/api/people", { displayName: name, role, secret: "adultpin1" })).status).toBe(201);
  }
  const marlow = row("Marlow"), juniper = row("Juniper");
  expect(enrollVoiceSample(marlow, marlow.id, vec([0, 1])).ok).toBe(true);
  expect(enrollVoiceSample(juniper, juniper.id, vec([1, 1])).ok).toBe(true);
  return { owner, marlow, juniper };
}

test("an opted-in voice is named", async () => {
  const { owner, marlow, juniper } = await household();
  optIn(owner, marlow, true); optIn(owner, juniper, true);
  enrollVoice(marlow, true); enrollVoice(juniper, true);
  expect(nameVoice(vec([0, 1], [5, 0.2]))).toEqual({ personId: marlow.id, displayName: "Marlow" });
  expect(nameVoice(vec([1, 1]))).toEqual({ personId: juniper.id, displayName: "Juniper" });
});

test("a stranger, a voice between two people and a wrong-sized vector are unknown", async () => {
  const { owner, marlow, juniper } = await household();
  optIn(owner, marlow, true); optIn(owner, juniper, true);
  enrollVoice(marlow, true); enrollVoice(juniper, true);
  expect(nameVoice(vec([9, 1]))).toBeNull();
  expect(nameVoice(vec([0, 1], [1, 1]))).toBeNull();
  expect(nameVoice([1, 0, 0])).toBeNull();
});

test("a person who has not opted in is never named", async () => {
  const { owner, marlow } = await household();
  expect(nameVoice(vec([0, 1]))).toBeNull();
  optIn(owner, marlow, true);
  enrollVoice(marlow, true);
  expect(nameVoice(vec([0, 1]))?.personId).toBe(marlow.id);
  optIn(owner, marlow, false);
  expect(nameVoice(vec([0, 1]))).toBeNull();
});

test("a person whose voice print enrollment is unset is never named", async () => {
  const { owner, marlow } = await household();
  optIn(owner, marlow, true);
  expect(nameVoice(vec([0, 1]))).toBeNull();
  enrollVoice(marlow, true);
  resetDb();
  const fresh = await household();
  optIn(fresh.owner, fresh.marlow, true);
  enrollVoice(fresh.marlow, true);
  expect(nameVoice(vec([0, 1]))?.personId).toBe(fresh.marlow.id);
});

test("naming returns a name only and changes nothing about the person", async () => {
  const { owner, marlow } = await household();
  optIn(owner, marlow, true);
  enrollVoice(marlow, true);
  resetDb();
  const fresh = await household();
  optIn(fresh.owner, fresh.marlow, true);
  enrollVoice(fresh.marlow, true);
  const before = row("Marlow");
  expect(Object.keys(nameVoice(vec([0, 1]))!).sort()).toEqual(["displayName", "personId"]);
  expect(row("Marlow")).toEqual(before);
});
