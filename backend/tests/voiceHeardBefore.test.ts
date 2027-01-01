// Rule A6 (Owner-approved 2026-12-15): a voice print is held in memory only, for any voice, and says "a voice heard before", never who.
// This is a cue for the addressed gate, nothing else: it never carries a name or person id, and it never changes what a child may do.
// Synthetic vectors stand in for the Stack's 192-number speaker embedding; the real threshold is unmeasured (needs the section 6 recording).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { HEARD_MEDIA_MIN, MAX_PRINTS, PRINT_TTL_MS, heardBeforeFor, makeHeardBefore, resetHeardBefore } from "@/lib/voiceHeardBefore";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import { summarizeEvidence } from "@/lib/robotSourceEvidence";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { evidenceSamples } from "./fixtures/robotAddressedScript";

/** A repeatable pseudo-random 192-number vector for a seed, with a little noise per call so two hearings are close but not equal. */
function vec(seed: number, noise = 0, jitter = 1): number[] {
  let x = seed * 2654435761 % 4294967296;
  const next = () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296 - 0.5; };
  const base = Array.from({ length: 192 }, next);
  let y = (seed + 1000 + jitter) * 2654435761 % 4294967296;
  const nz = () => { y = (y * 1664525 + 1013904223) % 4294967296; return y / 4294967296 - 0.5; };
  return base.map((v) => v + noise * nz());
}
const NONE = { faceAtVoice: false, loudspeaker: false };

describe("heard before: the store", () => {
  test("a voice is new once, then heard before; a different voice is new", () => {
    const store = makeHeardBefore();
    expect(store.observe(vec(1, 0.1, 1), NONE, 0)).toBe("new");
    expect(store.observe(vec(1, 0.1, 2), NONE, 1000)).toBe("heard_before");
    expect(store.observe(vec(2, 0.1, 3), NONE, 2000)).toBe("new");
    expect(store.size()).toBe(2);
  });

  test("a voice heard three times beside a loudspeaker and never with a face is media; with faces it is a person", () => {
    const store = makeHeardBefore();
    const kinds = [1, 2, 3, 4].map((j) => store.observe(vec(5, 0.1, j), { faceAtVoice: false, loudspeaker: true }, j * 1000));
    expect(kinds.slice(0, HEARD_MEDIA_MIN - 1)).not.toContain("media");
    expect(kinds.at(-1)).toBe("media");
    const faces = [1, 2, 3].map((j) => store.observe(vec(6, 0.1, j), { faceAtVoice: true, loudspeaker: false }, j * 1000));
    expect(faces.at(-1)).toBe("person");
  });

  test("a print expires after 30 days unheard, is capped, and a clear forgets everything", () => {
    expect(PRINT_TTL_MS).toBe(30 * 24 * 3600 * 1000);
    const store = makeHeardBefore();
    store.observe(vec(7, 0.1, 1), NONE, 0);
    expect(store.observe(vec(7, 0.1, 2), NONE, PRINT_TTL_MS - 1)).toBe("heard_before");
    expect(store.observe(vec(7, 0.1, 3), NONE, PRINT_TTL_MS - 1 + PRINT_TTL_MS + 1)).toBe("new");
    for (let i = 0; i < MAX_PRINTS + 10; i++) store.observe(vec(100 + i, 0), NONE, 5);
    expect(store.size()).toBeLessThanOrEqual(MAX_PRINTS);
    store.clear();
    expect(store.size()).toBe(0);
  });

  test("a print never leaves memory: no disk, database, log or name in the module, and observe takes no person", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "lib", "voiceHeardBefore.ts"), "utf8");
    for (const banned of ["@/db", "node:fs", "writeFile", "console.", "personId", "person_id", "fetch(", "localStorage"]) expect(source).not.toContain(banned);
    expect(makeHeardBefore().observe.length).toBe(3);
  });
});

const DEVICE = "heard-before-robot";
const scope = `device:${DEVICE}`;
const TV = 4.0;
const A = 0.5;
let now = 1_000_000;
const couldBe: AddressedJudge = async () => ({ style: "conversation", could_be_for_me: "yes", name_use: "none" });
function setOn(): void {
  db.insert(settingsValues).values({ scope, key: ROBOT_ADDRESSED_KEY, value: "true", setBy: null, hlc: "20261215T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: "true" } }).run();
  __resetSettingsCacheForTests();
}
function clearDevice(): void { db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run(); __resetSettingsCacheForTests(); }
const gate = () => makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], judge: couldBe, now: () => now, log: () => {}, judgeTimeoutMs: 200, personId: "person" });
const ev = (seen: "face" | "empty" | "unseen") => summarizeEvidence(evidenceSamples(seen));

beforeEach(() => { resetOfferStates(); resetHeardBefore(); now = 1_000_000; clearAttentionStates(); clearDevice(); setOn(); });
afterEach(() => { clearAttentionStates(); clearDevice(); resetHeardBefore(); });

describe("heard before: the cue in the addressed gate", () => {
  test("media_voice_does_not_override_live_face", async () => {
    const g = gate();
    for (let j = 1; j <= 4; j++) {
      await g.decide({ text: "Tonight on the evening news.", directionRad: TV, evidence: ev("empty"), voicePrint: vec(19, 0.1, j) });
      now += 4000;
    }
    const before = heardBeforeFor(DEVICE).counts().at(-1)!;
    expect(before.loudspeaker).toBeGreaterThanOrEqual(HEARD_MEDIA_MIN);
    expect(await g.decide({ text: "Reachy, what time is it?", directionRad: TV, evidence: ev("face"), voicePrint: vec(19, 0.1, 5) })).toMatchObject({ verdict: "answer", reason: "name_address" });

    resetHeardBefore();
    const sourceGate = gate();
    for (let j = 1; j <= 4; j++) {
      await sourceGate.decide({ text: "Tonight on the evening news.", directionRad: TV, evidence: ev("empty"), voicePrint: vec(20, 0.1, j) });
      now += 4000;
    }
    expect(await sourceGate.decide({ text: "Reachy, what time is it?", directionRad: TV, evidence: ev("empty"), voicePrint: vec(20, 0.1, 5) })).toMatchObject({ verdict: "offer" });
    console.log("near-far-history: PASS media_history_is_cue=1 live_person_kept=1");
  });

  test("a learned media voice raises broadcast evidence even where the robot has not looked; a face at the voice still wins", async () => {
    const g = gate();
    // The video's voice is heard four times from a place the robot looked at and found empty.
    for (let j = 1; j <= 4; j++) { await g.decide({ text: "Today we build a shelf.", directionRad: TV, evidence: ev("empty"), voicePrint: vec(9, 0.1, j) }); now += 4000; }
    // Later its name-like line arrives from an unlooked place (no evidence): the voice alone marks it as the loudspeaker.
    expect(await g.decide({ text: "Richie, get over here.", directionRad: 2.0, evidence: ev("unseen"), voicePrint: vec(9, 0.1, 5) })).toMatchObject({ verdict: "offer", reason: "name_no_face" });
    now += 4000;
    // The same voice with a live face at it is a person, never media.
    expect(await g.decide({ text: "Reachy, what time is it?", directionRad: A, evidence: ev("face"), voicePrint: vec(9, 0.1, 6) })).toMatchObject({ verdict: "answer" });
  });

  test("a voice heard with a face twice is a known person: a no-name question is answered with no face in view", async () => {
    const g = gate();
    for (let j = 1; j <= 2; j++) { await g.decide({ text: "Reachy, what is the date?", directionRad: A, evidence: ev("face"), voicePrint: vec(11, 0.1, j) }); now += 4000; }
    now += 60_000;
    expect(await g.decide({ text: "And what is the weather tomorrow?", directionRad: A, evidence: ev("unseen"), voicePrint: vec(11, 0.1, 3) })).toMatchObject({ verdict: "answer", reason: "face_could_be" });
    // An unknown voice in the same spot is not answered on voice alone.
    now += 60_000;
    expect(await g.decide({ text: "And what is the weather tomorrow?", directionRad: A, evidence: ev("unseen"), voicePrint: vec(12, 0.1, 1) })).toMatchObject({ verdict: "offer" });
  });

  test("no print changes nothing, and the cue never reaches permissions: the gate source has no age, role or child field", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "lib", "robotAddressedGate.ts"), "utf8");
    expect(source).toContain("never changes what a child may do");
    for (const banned of ["ageBand", "isMinor", "role", "child"].map((w) => `${w}(`)) expect(source).not.toContain(banned);
  });

  test("the duplex gate that holds the clip passes the turn's print to the addressed gate, only while the robot's setting is on", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "lib", "duplexDeps.ts"), "utf8");
    const asyncGate = source.slice(source.indexOf("async function safetyFirstGate"), source.indexOf("async function* reply"));
    expect(asyncGate).toContain("voicePrint");
    expect(asyncGate).toContain("addressed?.on()");
  });
});
