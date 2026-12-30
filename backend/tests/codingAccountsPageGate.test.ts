// PREP-34: the Agent accounts page is for any adult allowed to code, with or without coding API keys or a local coding model.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { settingsViewerFor } from "@/lib/settingsAreas";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

function person(role: "owner" | "adult" | "teen" | "child"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Willow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
const can = (p: PersonRow) => settingsViewerFor(p).capabilities.has("coding.accounts");
beforeEach(() => { resetDb(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("who may open Agent accounts", () => {
  test("an adult with coding on, with no API keys and no local model", () => { expect(can(person("adult"))).toBe(true); expect(can(person("owner"))).toBe(true); });
  test("never a child or a teen", () => { expect(can(person("child"))).toBe(false); expect(can(person("teen"))).toBe(false); });
  test("not when coding is off", () => { setHouseholdSettingValue("coding.enabled", false); expect(can(person("adult"))).toBe(false); });
});
