// Talk timing, step 2: the addressed gate with what the robot saw. A name from a place found empty more than once earns a look and
// no reply; a person in view at the voice is answered with no name when the judge agrees; one log line names every cue that fired.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { summarizeEvidence } from "@/lib/robotSourceEvidence";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { evidenceSamples } from "./fixtures/robotAddressedScript";

const DEVICE = "addressed-evidence-robot";
const scope = `device:${DEVICE}`;
const A = 0.5;
const TV = 4.0;

function setOn(): void {
  db.insert(settingsValues).values({ scope, key: ROBOT_ADDRESSED_KEY, value: "true", setBy: null, hlc: "20261214T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: "true" } }).run();
  __resetSettingsCacheForTests();
}
function clearDevice(): void {
  db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run();
  __resetSettingsCacheForTests();
}

let now = 1_000_000;
let logs: string[] = [];
const couldBe: AddressedJudge = async () => ({ style: "conversation", could_be_for_me: "yes", name_use: "none" });
const gate = () => makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], judge: couldBe, now: () => now, log: (line) => logs.push(line), judgeTimeoutMs: 200, personId: "person" });
const empty = () => summarizeEvidence(evidenceSamples("empty"));
const face = () => summarizeEvidence(evidenceSamples("face"));

beforeEach(() => { resetOfferStates(); now = 1_000_000; logs = []; clearAttentionStates(); clearDevice(); setOn(); });
afterEach(() => { clearAttentionStates(); clearDevice(); });

describe("the addressed gate with what the robot saw", () => {
  test("a name from a place found empty twice earns a look, not a reply, and the log names every cue", async () => {
    const g = gate();
    expect(await g.decide({ text: "Get out.", directionRad: TV, evidence: empty() })).toMatchObject({ verdict: "offer" });
    now += 4000;
    expect(await g.decide({ text: "Sit down.", directionRad: TV, evidence: empty() })).toMatchObject({ verdict: "offer" });
    now += 4000;
    expect(await g.decide({ text: "Richie, get over here.", directionRad: TV, evidence: empty() })).toMatchObject({ verdict: "offer", reason: "name_no_face" });
    expect(logs.at(-1)).toMatch(/^\[robot-addressed\] verdict=offer reason=name_no_face chars=22 judged=false ms=\d+ cues=name_address,looked,no_face_at_voice,loudspeaker offer=[a-z_]+ cue=[a-z,]+$/u);
    // The same words through the fast path get the same answer.
    now += 4000;
    expect(g.decideSync({ text: "Reachy, come here.", directionRad: TV, evidence: empty() })).toMatchObject({ verdict: "offer", reason: "name_no_face" });
  });

  test("a person in view at the voice is answered with no name, even while the TV talks from an empty place", async () => {
    const g = gate();
    await g.decide({ text: "Get out.", directionRad: TV, evidence: empty() });
    now += 4000;
    expect(await g.decide({ text: "What's the weather like tomorrow?", directionRad: A, evidence: face() })).toMatchObject({ verdict: "answer", reason: "face_could_be" });
    expect(logs.at(-1)).toMatch(/ cues=face_at_voice,looked offer=[a-z_]+ cue=[a-z,]+$/u);
  });

  test("with no evidence the gate behaves as in step 1, and the log says no cue fired", async () => {
    const g = gate();
    expect(await g.decide({ text: "What's the weather like tomorrow?", directionRad: A })).toMatchObject({ verdict: "offer", reason: "judge_could_be" });
    expect(logs.at(-1)).toMatch(/ cues=none offer=[a-z_]+ cue=[a-z,]+$/u);
    now += 60_000;
    expect(await g.decide({ text: "Reachy, what time is it?", directionRad: A })).toMatchObject({ verdict: "answer", reason: "name_address" });
    expect(logs.at(-1)).toMatch(/ cues=name_address offer=[a-z_]+ cue=[a-z,]+$/u);
  });

  test("a voice the robot has not looked toward is never counted against", async () => {
    const g = gate();
    const unseen = () => summarizeEvidence(evidenceSamples("unseen"));
    for (let i = 0; i < 4; i += 1) { await g.decide({ text: "Is anybody home?", directionRad: TV, evidence: unseen() }); now += 4000; }
    expect(await g.decide({ text: "Reachy, what time is it?", directionRad: TV, evidence: unseen() })).toMatchObject({ verdict: "answer", reason: "name_address" });
  });
});
