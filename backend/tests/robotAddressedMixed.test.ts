// Hear a person over media, phase 1 (no voice prints): a line whose voice swings between a person with a face and a place with none is
// a mixture of two sources. A face at the voice answers it, and the empty place stays marked as a loudspeaker so the video alone still
// earns a look and no reply. Design: docs/design/hear-over-media-2026-12-15.md. Synthetic scenes; no recording of a real person.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import { summarizeEvidence } from "@/lib/robotSourceEvidence";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { evidenceSamples } from "./fixtures/robotAddressedScript";

const DEVICE = "addressed-mixed-robot";
const scope = `device:${DEVICE}`;
const TV = 4.0;
let now = 1_000_000;

function setOn(): void {
  db.insert(settingsValues).values({ scope, key: ROBOT_ADDRESSED_KEY, value: "true", setBy: null, hlc: "20261215T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: "true" } }).run();
  __resetSettingsCacheForTests();
}
function clearDevice(): void { db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run(); __resetSettingsCacheForTests(); }
const gate = () => makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], now: () => now, log: () => {}, personId: "person" });
const empty = () => summarizeEvidence(evidenceSamples("empty"));
const mixed = () => summarizeEvidence(evidenceSamples("mixed"));

beforeEach(() => { resetOfferStates(); now = 1_000_000; clearAttentionStates(); clearDevice(); setOn(); });
afterEach(() => { clearAttentionStates(); clearDevice(); });

describe("a person talking over a video", () => {
  test("person_beside_source_keeps_both_facts", async () => {
    const g = gate();
    const sourceOnly = empty();
    await g.decide({ text: "The weather is sunny today.", directionRad: TV, evidence: sourceOnly });
    await g.decide({ text: "More news after the break.", directionRad: TV, evidence: sourceOnly });
    expect(g.snapshot().empty).toHaveLength(1);
    now += 4000;
    expect(await g.decide({ text: "Reachy, what time is it?", directionRad: TV, evidence: summarizeEvidence(evidenceSamples("face")) })).toMatchObject({ verdict: "answer", reason: "name_address" });
    now += 4000;
    expect(await g.decide({ text: "Reachy, the forecast is next.", directionRad: TV, evidence: sourceOnly })).toMatchObject({ verdict: "offer", reason: "name_no_face" });
    console.log("near-far-fusion: PASS person_cue_wins=1 source_only_replies=0");
  });

  test("a voice that swings between a face and an empty place is a mixture with a face at the voice", () => {
    expect(summarizeEvidence(evidenceSamples("mixed"))).toMatchObject({ faceAtVoice: true, noFaceAtVoice: false, mixed: true });
    // A face alone, an empty place alone and a single flicker are not mixtures.
    expect(summarizeEvidence(evidenceSamples("face")).mixed).toBeFalsy();
    expect(summarizeEvidence(evidenceSamples("empty")).mixed).toBeFalsy();
    const oneEmpty = (evidenceSamples("mixed") as Array<Record<string, unknown>>).map((s, i) => (i === 1 ? s : { ...s, voice_bearing_deg: 30 }));
    expect(summarizeEvidence(oneEmpty).mixed).toBeFalsy();
  });

  test("the person is answered, and the video's place stays a loudspeaker for the next line", async () => {
    const g = gate();
    await g.decide({ text: "Get out.", directionRad: TV, evidence: empty() });
    now += 4000;
    await g.decide({ text: "Sit down.", directionRad: TV, evidence: empty() });
    now += 4000;
    // The chip tracks the louder voice, so the line's direction reads the video's place while the person speaks over it.
    expect(await g.decide({ text: "Reachy, what's the weather tomorrow?", directionRad: TV, evidence: mixed() })).toMatchObject({ verdict: "answer", reason: "name_address" });
    now += 4000;
    // The video alone says the name: its place is still marked, so this earns a look and no reply.
    expect(await g.decide({ text: "Richie, get over here.", directionRad: TV, evidence: empty() })).toMatchObject({ verdict: "offer", reason: "name_no_face" });
  });

  test("a face at the voice stops the direction drop on the fast path, as it does on the safety path", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "lib", "duplexDeps.ts"), "utf8");
    const sync = source.slice(source.indexOf("function utteranceGate"), source.indexOf("async function safetyFirstGate"));
    // The fast path asks the source label with what the robot saw; a face at the voice makes the line a person's, so it is not dropped.
    expect(sync).toContain("sourceLabelerFor(robotDeviceId).label({ directionRad: input.directionRad, ...(faces ? { evidence: faces } : {})");
  });
});
