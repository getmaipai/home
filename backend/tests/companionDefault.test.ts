import { expect, test } from "bun:test";
import { DEFAULT_PERSONA, DEFAULT_PERSONA_ID, PERSONAS, resolvePersona } from "@/lib/persona";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { STARTING_PERSONA_ID } from "@/lib/personaIds";
import { getPersonSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { removeHouseholdSynths } from "./support/freshCompanions";

test("people start with the bundled starting companion while unknown ids keep the neutral fallback", () => {
  resetDb(); // a fresh household: no synths or links left by earlier files
  removeHouseholdSynths(); // a fresh household: nothing left by earlier files
  const registryDefault = getRegistryKey("persona.active_id")?.default;
  expect(DEFAULT_PERSONA_ID).toBe("default");
  expect(DEFAULT_PERSONA.id).toBe("default");
  expect(PERSONAS.some((persona) => persona.id === DEFAULT_PERSONA_ID)).toBe(true);
  expect(registryDefault).toBe(STARTING_PERSONA_ID);
  expect(STARTING_PERSONA_ID).toBe("tessa");
  expect(getRegistryKey("persona.active_id")?.range?.options).toEqual(PERSONAS.map((persona) => persona.id));
  expect(resolvePersona("unknown-companion-id")).toBe(DEFAULT_PERSONA);
  db.insert(people).values({ id: "person-starting-companion-test", displayName: "Test", role: "adult", avatarSeed: "test", source: "local", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:test" } as never).run();
  const person = getPersonSettingValue(db.select().from(people).get()!, "persona.active_id");
  expect(person).toBe(STARTING_PERSONA_ID);
});
