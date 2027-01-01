// PERCEPT-29 (rule I12): people met at home on the robot's voice path. One household switch, no consent step, one guest profile and one
// encrypted voice print per name, and "forget me" takes it back out. Synthetic vectors only; no recording of a real person.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { hearForMeeting } from "@/lib/perception/meetVoice";
import { metSpeakerFor } from "@/lib/perception/speakerNow";
import { namedMetFaces, nameUnnamedFace, seenBefore } from "@/lib/perception/seenBefore";
import { setHouseholdSettingValue, setValue, __resetSettingsCacheForTests } from "@/lib/settings";
import { encryptSecret } from "@/lib/secrets";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

/** A 192-dimension vector with one hot slot, so two different speakers never look alike. */
const vec = (hot: number) => Array.from({ length: 192 }, (_, i) => (i === hot ? 1 : 0));

let owner: PersonRow;

beforeEach(async () => {
  resetDb();
  __setStackClientForTests({ speakerEmbedding: async () => ({ data: { model_id: "nemo-titanet-small-v1", dim: 192, embedding: vec(0) }, identity: null }) } as never);
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
});
afterEach(() => { __resetStackEngineForTests(); __setStackClientForTests(null); });

const guests = () => db.select().from(people).where(eq(people.role, "guest")).all().filter((person) => person.deletedAt === null);
const printsOf = (personId: string) => db.select().from(biometricPrints).where(eq(biometricPrints.personId, personId)).all();

describe("the household switch", () => {
  test("off stores nothing at all", () => {
    expect(setHouseholdSettingValue("people.learn_at_home", false).ok).toBe(true);
    __resetSettingsCacheForTests();
    expect(hearForMeeting({ text: "My name is Nova.", embedding: vec(3), actor: owner, companion: null })).toBeNull();
    expect(guests()).toEqual([]);
    expect(db.select().from(biometricPrints).all()).toEqual([]);
  });

  test("on learns the name into one guest profile with one voice print", () => {
    expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
    __resetSettingsCacheForTests();
    expect(hearForMeeting({ text: "My name is Nova.", embedding: vec(4), actor: owner, companion: null })).toEqual({ kind: "learned", name: "Nova" });
    const held = guests();
    expect(held.map((person) => person.displayName)).toEqual(["Nova"]);
    expect(held[0]!.source).toBe("hub");
    const prints = printsOf(held[0]!.id);
    expect(prints).toHaveLength(1);
    expect(prints[0]!.modality).toBe("voice");
    expect(prints[0]!.modelId).toBe("nemo-titanet-small-v1");
    expect(prints[0]!.dim).toBe(192);
    expect(prints[0]!.embeddingEncrypted).not.toContain(",1,");
  });

  test("a line that only says 'this is' stores nothing", () => {
    expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
    __resetSettingsCacheForTests();
    expect(hearForMeeting({ text: "This is Nova.", embedding: vec(5), actor: owner, companion: null })).toBeNull();
    expect(guests()).toEqual([]);
  });

  test("an enrolled household voice is not learned twice", () => {
    expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
    expect(setValue(owner, `person:${owner.id}`, "person.voice.match", true).ok).toBe(true);
    expect(setValue(owner, `person:${owner.id}`, "person.voice_print.enrollment", true).ok).toBe(true);
    __resetSettingsCacheForTests();
    // Enroll the household member first, then hear them say their own name.
    db.insert(biometricPrints).values({
      id: "print-household-sage", personId: owner.id, subjectKind: "household", modality: "voice", modelId: "nemo-titanet-small-v1",
      modelSha256: "ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e", dim: 192,
      embeddingEncrypted: encryptSecret(JSON.stringify(vec(6))), capturedBy: owner.id, consentAt: new Date().toISOString(), consentedByPersonId: owner.id,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null, hlc: "1:0:test",
    }).run();
    expect(hearForMeeting({ text: "My name is Nova.", embedding: vec(6), actor: owner, companion: null })).toBeNull();
    expect(guests()).toEqual([]);
  });

  test("a stored household print with enrollment off is not named by voice, but the household name is not doubled", () => {
    expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
    expect(setValue(owner, `person:${owner.id}`, "person.voice.match", true).ok).toBe(true);
    expect(setValue(owner, `person:${owner.id}`, "person.voice_print.enrollment", false).ok).toBe(true);
    __resetSettingsCacheForTests();
    db.insert(biometricPrints).values({
      id: "print-household-sage-off", personId: owner.id, subjectKind: "household", modality: "voice", modelId: "nemo-titanet-small-v1",
      modelSha256: "ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e", dim: 192,
      embeddingEncrypted: encryptSecret(JSON.stringify(vec(6))), capturedBy: owner.id, consentAt: new Date().toISOString(), consentedByPersonId: owner.id,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null, hlc: "1:0:test",
    }).run();
    expect(hearForMeeting({ text: "My name is Nova.", embedding: vec(6), actor: owner, companion: null })).toEqual({ kind: "learned", name: "Nova" });
    expect(guests().map((person) => person.displayName)).toEqual(["Nova"]);
  });

  test("forget me removes the guest and their print", () => {
    expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
    __resetSettingsCacheForTests();
    expect(hearForMeeting({ text: "My name is Marlow.", embedding: vec(7), actor: owner, companion: null })).toEqual({ kind: "learned", name: "Marlow" });
    const held = guests();
    expect(printsOf(held[0]!.id)).toHaveLength(1);
    expect(hearForMeeting({ text: "forget me", embedding: vec(7), actor: owner, companion: null })).toEqual({ kind: "forgotten" });
    expect(guests()).toEqual([]);
    const prints = printsOf(held[0]!.id);
    expect(prints.every((print) => print.embeddingEncrypted === null && print.deletedAt !== null)).toBe(true);
    expect(hearForMeeting({ text: "forget me", embedding: vec(7), actor: owner, companion: null })).toBeNull();
  });
});
describe("one person, one record", () => {
  test("saying your name again does not make a second guest, and a household name is never doubled", () => {
    expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
    __resetSettingsCacheForTests();
    hearForMeeting({ text: "My name is Nova.", embedding: vec(3), actor: owner, companion: null });
    hearForMeeting({ text: "My name is Nova.", embedding: vec(3), actor: owner, companion: null });
    expect(guests().map((g) => g.displayName)).toEqual(["Nova"]);
    expect(hearForMeeting({ text: "My name is Sage.", embedding: vec(5), actor: owner, companion: null })).toBeNull();
    expect(guests().length).toBe(1);
  });
});

describe("the face and voice of one person stay linked on later days", () => {
  afterEach(() => { setSystemTime(); });

  test("45 days on, past the unnamed face limit, the voice and the face still give the one person (plan P16)", () => {
    expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
    __resetSettingsCacheForTests();
    const first = Date.parse("2027-01-01T12:00:00Z");
    setSystemTime(new Date(first));
    const face = Float32Array.from({ length: 128 }, (_, i) => (i === 2 ? 1 : 0));
    const met = seenBefore(null, face);
    hearForMeeting({ text: "My name is Nova.", embedding: vec(6), actor: owner, companion: null });
    const nova = guests()[0]!;
    expect(nameUnnamedFace(met.id, nova.id)).toBe(true);

    setSystemTime(new Date(first + 45 * 24 * 60 * 60 * 1000));
    seenBefore(null, Float32Array.from({ length: 128 }, (_, i) => (i === 9 ? 1 : 0))); // the pass that drops expired unnamed faces
    expect(metSpeakerFor(vec(6), owner, null)).toEqual({ id: nova.id, name: "Nova" });
    expect(namedMetFaces(null).map((row) => row.personId)).toEqual([nova.id]);
  });
});
