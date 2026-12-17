// PERCEPT-14: a Spanish home with no chosen voice speaks with the installed Spanish voice.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { voiceForSpeech } from "@/lib/voiceForSpeech";
import { __setOfferedVoicesForTests } from "@/lib/voiceResolve";
import type { PersonRow } from "@/types";

let owner: PersonRow;

beforeEach(async () => {
  resetDb();
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
});
afterEach(() => __setOfferedVoicesForTests(undefined));

const spanishInstalled = () => __setOfferedVoicesForTests([{ id: "pocket-tts-voice-es-alba" } as never]);

test("a Spanish home speaks Spanish when the voice is installed", () => {
  spanishInstalled();
  expect(setHouseholdSettingValue("household.locale", "es").ok).toBe(true);
  expect(voiceForSpeech({ actor: owner })).toBe("es/alba");
});

test("an English home, or a missing voice, stays on the default", () => {
  spanishInstalled();
  expect(voiceForSpeech({ actor: owner })).toBe("default");
  expect(setHouseholdSettingValue("household.locale", "es").ok).toBe(true);
  __setOfferedVoicesForTests([]);
  expect(voiceForSpeech({ actor: owner })).toBe("default");
});

test("a chosen voice still wins", () => {
  spanishInstalled();
  expect(setHouseholdSettingValue("household.locale", "es").ok).toBe(true);
  expect(voiceForSpeech({ actor: owner, companionVoice: "javert" })).toBe("javert");
});
