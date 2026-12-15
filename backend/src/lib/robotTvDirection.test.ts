import { describe, expect, test } from "bun:test";
import { isTvCalibrationPhrase, matchesIgnoredTvDirection, shouldDropTvUtterance, tvDirectionDropForTurn, wakePhrasePresent } from "./robotTvDirection";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { ROBOT_TV_DIRECTIONS_KEY } from "@/settings/robotTvDirectionKeys";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { and, eq } from "drizzle-orm";

describe("robot TV direction decisions", () => {
  test("drops only a matching-direction unrecognized non-wake utterance with no safety action", () => {
    expect(shouldDropTvUtterance({ matchingDirection: true, enrolledVoice: false, wakePhrase: false, safetyAction: "allow" })).toBe(true);
    expect(shouldDropTvUtterance({ matchingDirection: false, enrolledVoice: false, wakePhrase: false, safetyAction: "allow" })).toBe(false);
    expect(shouldDropTvUtterance({ matchingDirection: true, enrolledVoice: true, wakePhrase: false, safetyAction: "allow" })).toBe(false);
    expect(shouldDropTvUtterance({ matchingDirection: true, enrolledVoice: false, wakePhrase: true, safetyAction: "allow" })).toBe(false);
    expect(shouldDropTvUtterance({ matchingDirection: true, enrolledVoice: false, wakePhrase: false, safetyAction: "allow_with_resources" })).toBe(false);
    expect(shouldDropTvUtterance({ matchingDirection: true, enrolledVoice: false, wakePhrase: false, safetyAction: "allow", crisisInProgress: true })).toBe(false);
  });
  test("matches circular angles within tolerance, and treats missing direction as unsure", () => {
    const scope = "device:test-robot";
    db.insert(settingsValues).values({ scope, key: ROBOT_TV_DIRECTIONS_KEY, value: JSON.stringify({ directions: [6.2], tolerance_rad: 0.2 }), setBy: null, hlc: "20261213T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() }).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: JSON.stringify({ directions: [6.2], tolerance_rad: 0.2 }) } }).run();
    __resetSettingsCacheForTests();
    expect(matchesIgnoredTvDirection("test-robot", 0.05)).toBe(true);
    expect(matchesIgnoredTvDirection("test-robot", 1)).toBe(false);
    expect(matchesIgnoredTvDirection("test-robot", undefined)).toBe(false);
    db.delete(settingsValues).where(and(eq(settingsValues.scope, scope), eq(settingsValues.key, ROBOT_TV_DIRECTIONS_KEY))).run();
    __resetSettingsCacheForTests();
  });
  test("calibrates only on the explicit phrases while robot audio is active", () => {
    expect(isTvCalibrationPhrase("That's the TV.", true)).toBe("ignore");
    expect(isTvCalibrationPhrase("ignore the TV", true)).toBe("ignore");
    expect(isTvCalibrationPhrase("stop ignoring", true)).toBe("stop");
    expect(isTvCalibrationPhrase("that's the TV", false)).toBeNull();
    expect(isTvCalibrationPhrase("that TV is loud", true)).toBeNull();
  });
  test("does not let an unauthenticated TV calibration phrase set an ignored direction", () => {
    const actor = { id: "person", role: "adult" } as import("@/types").PersonRow;
    const decision = tvDirectionDropForTurn({ deviceId: "test-robot", sourceDirectionRad: 1, text: "ignore the TV", actor, robotTalking: true });
    expect(decision.calibration).toBeNull();
  });
  test("safety and crisis signals prevent direction suppression for minor profiles too", () => {
    const actor = { id: "child", role: "child" } as import("@/types").PersonRow;
    const decision = tvDirectionDropForTurn({ deviceId: "test-robot", sourceDirectionRad: 1, text: "I want to kill myself", actor, robotTalking: true });
    expect(decision.drop).toBe(false);
    expect(decision.calibration).toBeNull();
  });
  test("recognizes the wake phrase", () => {
    expect(wakePhrasePresent("Hey MaiPai, what time is it?" )).toBe(true);
    expect(wakePhrasePresent("Weather is nice today.")).toBe(false);
  });
});

import { automaticTvDirectionDropForTurn } from "./robotTvDirection";
import { clearLearnedTv } from "./robotTvLearning";
import { setHouseholdSettingValue } from "@/lib/settings";
import { ROBOT_TV_LEARNING_KEY } from "@/settings/robotTvDirectionKeys";
import { beforeEach, afterEach } from "bun:test";
const broadcast = "The documentary continues with a description of the forest and its seasonal changes. The narrator describes the trees and the animals moving through the valley. The scene then changes to a river where the camera follows the water downstream, with a long explanation of the landscape.";
const adult = { id: "person", role: "adult" } as import("@/types").PersonRow;
const autoInput = { deviceId: "auto-test-robot", sourceDirectionRad: 1, text: broadcast, actor: adult, robotTalking: false };
const background = async () => ({ background: true, screenWithoutPerson: false });
async function teach() {
  for (let i = 0; i < 10; i++) await automaticTvDirectionDropForTurn(autoInput, background, i * 30_000);
}
beforeEach(() => { clearLearnedTv(); setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true); });
afterEach(() => {
  clearLearnedTv();
  db.delete(settingsValues).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, ROBOT_TV_LEARNING_KEY))).run();
  __resetSettingsCacheForTests();
});
describe("automatic TV gate integration", () => {
  test("learns TV sequences and never assesses or drops safety/crisis speech", async () => {
    await teach();
    expect((await automaticTvDirectionDropForTurn(autoInput, background, 300_000)).drop).toBe(true);
    for (const role of ["adult", "child", "teen"]) {
      const result = await automaticTvDirectionDropForTurn({ ...autoInput, actor: { ...adult, role } as typeof adult, text: "I want to kill myself" }, async () => { throw new Error("must not assess safety"); }, 310_000);
      expect(result.drop).toBe(false);
    }
  });
  test("a person talking to the robot never teaches a direction", async () => {
    const addressed = async () => ({ background: false, screenWithoutPerson: true });
    for (let i = 0; i < 15; i++) expect((await automaticTvDirectionDropForTurn({ ...autoInput, text: "Can you help me understand this? " + broadcast }, addressed, i * 30_000)).drop).toBe(false);
  });
  test("wake phrase, enrolled voice and a live face unlearn", async () => {
    for (const extra of [
      { text: "Hey MaiPai " + broadcast },
      { speakerEvidence: { basis: "voice", level: "confirmed" } },
      { sourceEvidence: { v: 1, t_ns: 1, speech: true, voice_bearing_deg: 57, align_ms: 0, faces: [{ bearing_deg: 57, width_px: 100, age_ms: 0 }] } },
    ]) {
      clearLearnedTv(); await teach();
      expect((await automaticTvDirectionDropForTurn({ ...autoInput, ...extra }, background, 300_000)).drop).toBe(false);
      expect((await automaticTvDirectionDropForTurn(autoInput, background, 330_000)).reason).not.toBe("direction");
    }
  });
  test("off clears learning, on starts fresh, and short replies are people", async () => {
    await teach();
    expect(setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, false).ok).toBe(true);
    expect((await automaticTvDirectionDropForTurn(autoInput, background, 300_000)).drop).toBe(false);
    setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true);
    expect((await automaticTvDirectionDropForTurn(autoInput, background, 330_000)).reason).not.toBe("direction");
    clearLearnedTv(); await teach();
    expect((await automaticTvDirectionDropForTurn({ ...autoInput, text: "Yes, please." }, background, 300_000)).drop).toBe(false);
    expect((await automaticTvDirectionDropForTurn(autoInput, background, 330_000)).reason).not.toBe("direction");
  });
});

describe("speech that sounds like a video is ignored on the first hearing", () => {
  const clip = "Welcome back to the channel everybody, today we are taking this thing apart to see what is inside.";
  const heard = { ...autoInput, text: clip, sourceDirectionRad: undefined };
  test("broadcast content is dropped with no learned direction", async () => {
    const result = await automaticTvDirectionDropForTurn(heard, background, 1_000);
    expect(result.drop).toBe(true);
    expect(result.reason).toBe("content");
  });
  test("speech to the robot, a named call, a known voice, a short remark and an unsure judge are all answered", async () => {
    const no = async () => ({ background: false, screenWithoutPerson: false });
    expect((await automaticTvDirectionDropForTurn(heard, no, 1_000)).drop).toBe(false);
    for (const extra of [
      { text: "Hey MaiPai, " + clip },
      { speakerEvidence: { basis: "voice", level: "confirmed" } },
      { text: "Yes, please." },
    ]) expect((await automaticTvDirectionDropForTurn({ ...heard, ...extra }, background, 1_000)).drop).toBe(false);
  });
});

describe("talk timing step 2: a direction the robot looked at and found empty", () => {
  const short = { ...autoInput, deviceId: "auto-empty-robot", text: "Get out." };
  const never = async () => { throw new Error("a short line is not judged by its words"); };
  test("teaches the TV direction on short lines too", async () => {
    for (let i = 0; i < 10; i++) expect((await automaticTvDirectionDropForTurn(short, never, i * 30_000)).drop).toBe(false);
    clearLearnedTv();
    let last: Awaited<ReturnType<typeof automaticTvDirectionDropForTurn>> | undefined;
    for (let i = 0; i < 10; i++) last = await automaticTvDirectionDropForTurn({ ...short, knownEmpty: true }, never, i * 30_000);
    expect(last).toMatchObject({ drop: true, reason: "direction" });
  });
  test("a face at the voice never teaches, and forgets what was learned", async () => {
    let last: Awaited<ReturnType<typeof automaticTvDirectionDropForTurn>> | undefined;
    for (let i = 0; i < 9; i++) last = await automaticTvDirectionDropForTurn({ ...short, knownEmpty: true }, never, i * 30_000);
    last = await automaticTvDirectionDropForTurn({ ...short, faceAtVoice: true }, never, 9 * 30_000);
    expect(last?.drop).toBe(false);
    last = await automaticTvDirectionDropForTurn({ ...short, knownEmpty: true }, never, 10 * 30_000);
    expect(last?.drop).toBe(false);
  });
  test("a safety line is never dropped, whatever the robot saw", async () => {
    for (let i = 0; i < 10; i++) await automaticTvDirectionDropForTurn({ ...short, knownEmpty: true }, never, i * 30_000);
    const result = await automaticTvDirectionDropForTurn({ ...short, knownEmpty: true, text: "I want to kill myself" }, never, 310_000);
    expect(result.drop).toBe(false);
  });
});
