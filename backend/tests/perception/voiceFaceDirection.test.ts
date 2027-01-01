// The direction a voice came from weighs in on whose face it is (rules I12 and I13). The voice arrives through the real duplex gate with the
// robot's own evidence samples; the moving mouth arrives as the camera path reports it.
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import * as seenBefore from "@/lib/perception/seenBefore";
import * as speakerNow from "@/lib/perception/speakerNow";
import { noteMouth } from "@/lib/perception/speakingMouth";
import { setHouseholdSettingValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

const DEVICE = "device-voice-face-direction";
const owner = { id: "person-marlow-vf", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

// voice at 10 degrees; the robot looked and found a face only `faceBearing` degrees round.
const sample = (faceBearing: number) => ({ v: 1, t_ns: 1, speech: true, voice_bearing_deg: 10, align_ms: 20, looked: true, faces: [{ bearing_deg: faceBearing, width_px: 80, age_ms: 100 }] });
const spies: Array<{ mockRestore(): void }> = [];
let clock = Date.now();
beforeEach(() => {
  setHouseholdSettingValue(LEARN_AT_HOME_KEY, true);
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never));
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); setHouseholdSettingValue(LEARN_AT_HOME_KEY, false); });
afterAll(() => setSystemTime());

/** One moment of talking: the camera saw this face's mouth move, then the voice's words reached the gate. */
async function talk(face: string, faceBearing: number): Promise<void> {
  clock += 10_000;
  setSystemTime(new Date(clock));
  noteMouth(DEVICE, face, clock);
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE);
  await deps.safetyFirstGate!({ text: "the kettle has boiled", clip: new Float32Array(16000), evidence: [sample(faceBearing), sample(faceBearing)] });
}

describe("bearing agreement weighs the voice-face link (plan P17)", () => {
  test("a voice that came from where no face is never links to a face (plan P17)", async () => {
    const named = spyOn(seenBefore, "nameUnnamedFace").mockImplementation((() => undefined) as never); spies.push(named);
    spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-nadia-vf", name: "Nadia" }));
    await talk("face-far", 120);
    await talk("face-far", 120);
    expect(named).not.toHaveBeenCalled();
  });
  test("a voice from where the moving face is links after two sightings (plan P17)", async () => {
    const named = spyOn(seenBefore, "nameUnnamedFace").mockImplementation((() => undefined) as never); spies.push(named);
    spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-bruno-vf", name: "Bruno" }));
    await talk("face-near", 12);
    expect(named).not.toHaveBeenCalled();
    await talk("face-near", 12);
    expect(named).toHaveBeenCalledWith("face-near", "person-bruno-vf");
  });
});
