// Several faces in view (plan P43): whose mouth moves, fused with where the voice came from, through the camera path (speakingFrame) and the
// real duplex gate.
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import sharp from "sharp";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import * as seenBefore from "@/lib/perception/seenBefore";
import * as speakerNow from "@/lib/perception/speakerNow";
import type { Face } from "@/lib/pictures/likeness/faces";
import { __setPicturedForTests } from "@/lib/picturedRegions";
import { __setFaceModelForTests, speakingFrame } from "@/lib/robotFaces";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

const DEVICE = "device-several-faces";
const owner = { id: "person-marlow-sf", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", birthdate: "1988-01-01", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

// Two faces side by side in a 200 by 100 picture: image left is the robot's left.
const faceAt = (x: number): Face => ({ bbox: [x, 20, 40, 50], rightEye: [x + 12, 35], leftEye: [x + 28, 35], nose: [x + 20, 45], rightMouth: [x + 12, 58], leftMouth: [x + 28, 58], score: 0.9 });
const FACES = [faceAt(30), faceAt(130)];
const picture = async (open: "left" | "right" | "none"): Promise<Uint8Array> => {
  const pixels = Buffer.alloc(200 * 100, 100);
  const x = open === "left" ? 30 : open === "right" ? 130 : -1;
  if (x >= 0) for (let row = 52; row < 70; row++) pixels.fill(250, row * 200 + x + 10, row * 200 + x + 30);
  return new Uint8Array(await sharp(pixels, { raw: { width: 200, height: 100, channels: 1 } }).jpeg({ quality: 100 }).toBuffer());
};

const spies: Array<{ mockRestore(): void }> = [];
let clock = Date.now();
beforeEach(() => {
  setHouseholdSettingValue(LEARN_AT_HOME_KEY, true);
  expect(setValue(owner, `device:${DEVICE}`, "robot.perception.seen_before", true).ok).toBe(true);
  __setPicturedForTests(async (bytes) => bytes);
  __setFaceModelForTests({ toPng: async (jpeg) => jpeg, detect: async () => FACES, embed: async (_png, face) => Float32Array.from({ length: 128 }, (_, i) => (i === (face.bbox[0] < 100 ? 1 : 2) ? 1 : 0)) });
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never));
  spies.push(spyOn(seenBefore, "seenBefore").mockImplementation(((_c: unknown, vector: Float32Array) => ({ id: vector[1] === 1 ? "face-left" : "face-right", seenBefore: false })) as never));
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); __setFaceModelForTests(null); __setPicturedForTests(null); setHouseholdSettingValue(LEARN_AT_HOME_KEY, false); });
afterAll(() => setSystemTime());

// The voice is at +20 degrees (robot's left) or -20; the robot's own face reading has both faces.
const sample = (voice: number) => ({ v: 1, t_ns: 1, speech: true, voice_bearing_deg: voice, align_ms: 20, looked: true, faces: [{ bearing_deg: 20, width_px: 80, age_ms: 100 }, { bearing_deg: -20, width_px: 80, age_ms: 100 }] });

async function talk(mouth: "left" | "right", voice: number): Promise<void> {
  clock += 10_000;
  setSystemTime(new Date(clock));
  await speakingFrame(await picture("none"), DEVICE);
  await speakingFrame(await picture(mouth), DEVICE);
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE);
  await deps.safetyFirstGate!({ text: "the kettle has boiled", clip: new Float32Array(16000), evidence: [sample(voice), sample(voice)] });
}

describe("lip motion with bearing, several faces (plan P43)", () => {
  test("the moving mouth that the voice came from links to the voice (plan P43)", async () => {
    const named = spyOn(seenBefore, "nameUnnamedFace").mockImplementation((() => undefined) as never); spies.push(named);
    spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-nadia-sf", name: "Nadia" }));
    await talk("left", 20);
    await talk("left", 20);
    expect(named).toHaveBeenCalledWith("face-left", "person-nadia-sf");
  });
  test("a moving mouth on the other side of the room from the voice links nothing (plan P43)", async () => {
    const named = spyOn(seenBefore, "nameUnnamedFace").mockImplementation((() => undefined) as never); spies.push(named);
    spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-bruno-sf", name: "Bruno" }));
    await talk("right", 20);
    await talk("right", 20);
    await talk("right", 20);
    expect(named).not.toHaveBeenCalled();
  });
});
