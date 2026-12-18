// PERCEPT-30: Portuguese in Home. A pt-BR locale, the Portuguese voice for spoken replies, and Portuguese crisis help lines.
// Safety first: the crisis floor reads Portuguese (spec 0.1.570) before any of this is on.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { voiceForSpeech } from "@/lib/voiceForSpeech";
import { __setOfferedVoicesForTests } from "@/lib/voiceResolve";
import { SUPPORTED_LOCALES } from "@/lib/supportedLocales";
import { crisisSupportFor, CRISIS_RESOURCES_TEXT } from "@/lib/failureCopy";
import { checkSafety } from "@maipai/spec/safety/ts/classifier.js";
import type { PersonRow } from "@/types";

let owner: PersonRow;
beforeEach(async () => {
  resetDb();
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
});
afterEach(() => __setOfferedVoicesForTests(undefined));

test("pt-BR is a supported locale and a household can pick it", () => {
  expect(SUPPORTED_LOCALES).toContain("pt-BR");
  expect(setHouseholdSettingValue("household.locale", "pt-BR").ok).toBe(true);
});

test("a Portuguese home, or a Portuguese spoken turn, speaks with the Portuguese voice when it is installed", () => {
  __setOfferedVoicesForTests([{ id: "pocket-tts-voice-pt-alba" } as never]);
  expect(setHouseholdSettingValue("household.locale", "pt-BR").ok).toBe(true);
  expect(voiceForSpeech({ actor: owner })).toBe("pt/alba");
  expect(voiceForSpeech({ actor: owner, spoken: "es" })).toBe("default");
  expect(voiceForSpeech({ actor: owner, companionVoice: "javert" })).toBe("javert");
});

test("a Portuguese crisis message gets resources, and a Portuguese support block adds the local lines", () => {
  const result = checkSafety("Eu quero me matar", { isMinor: false });
  expect(result.action).toBe("allow_with_resources");
  const block = crisisSupportFor(CRISIS_RESOURCES_TEXT, "adult", "US", "pt-BR")!;
  const labels = block.actions.map((a) => a.label);
  expect(labels).toContain("Ligar 188 (CVV, Brasil)");
  expect(labels).toContain("Ligar 808 24 24 24 (SNS 24, Portugal)");
  // The existing 988 actions stay: safety only gets stricter.
  expect(labels).toContain("Call 988");
  // An English home is unchanged.
  expect(crisisSupportFor(CRISIS_RESOURCES_TEXT, "adult")!.actions.map((a) => a.label)).not.toContain("Ligar 188 (CVV, Brasil)");
  // A child still hears the trusted grown-up line first.
  expect(crisisSupportFor(CRISIS_RESOURCES_TEXT, "child", "US", "pt-BR")!.text.startsWith("Tell a grown-up")).toBe(true);
});
