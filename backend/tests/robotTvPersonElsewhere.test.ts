// Talk timing, step 1: a person somewhere in view does not make a television a person. Only a live face at the
// voice's own direction counts as evidence of live speech. Before this, any person in view switched the TV check off
// and erased a learned TV direction, so the check never worked while someone watched TV.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { automaticTvDirectionDropForTurn } from "@/lib/robotTvDirection";
import { clearLearnedTv } from "@/lib/robotTvLearning";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { ROBOT_TV_DIRECTIONS_KEY, ROBOT_TV_LEARNING_KEY } from "@/settings/robotTvDirectionKeys";
import type { RobotScene } from "@/lib/robotVision";
import type { PersonRow } from "@/types";

const DEVICE = "elsewhere-test-robot";
const scope = `device:${DEVICE}`;
const adult = { id: "person", role: "adult" } as PersonRow;
const broadcast = "The documentary continues with a description of the forest and its seasonal changes. The narrator describes the trees and the animals moving through the valley. The scene then changes to a river where the camera follows the water downstream, with a long explanation of the landscape.";
const personOnTheCouch = { people: 1, caption: "A person sits on a couch." } as unknown as RobotScene;
const emptyRoom = { people: 0, caption: "An empty room." } as unknown as RobotScene;
/** A live face 57 degrees to the left, exactly where the voice comes from. */
const faceAtVoice = { v: 1, t_ns: 1, speech: true, voice_bearing_deg: 57, align_ms: 0, faces: [{ bearing_deg: 57, width_px: 100, age_ms: 0 }] };
const background = async () => ({ background: true, screenWithoutPerson: false });
const input = { deviceId: DEVICE, sourceDirectionRad: 1, text: broadcast, actor: adult, robotTalking: false };

function ignoreDirection(direction: number): void {
  const value = JSON.stringify({ directions: [direction], tolerance_rad: 0.2 });
  db.insert(settingsValues).values({ scope, key: ROBOT_TV_DIRECTIONS_KEY, value, setBy: null, hlc: "20261214T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value } }).run();
  __resetSettingsCacheForTests();
}

beforeEach(() => { clearLearnedTv(); setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true); });
afterEach(() => {
  clearLearnedTv();
  db.delete(settingsValues).where(and(eq(settingsValues.scope, scope), eq(settingsValues.key, ROBOT_TV_DIRECTIONS_KEY))).run();
  db.delete(settingsValues).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, ROBOT_TV_LEARNING_KEY))).run();
  __resetSettingsCacheForTests();
});

describe("a person elsewhere in view", () => {
  test("the scene the caller already holds is the one that is judged", async () => {
    let caption: string | undefined;
    await automaticTvDirectionDropForTurn({ ...input, scene: personOnTheCouch }, async (seen) => { caption = seen.caption; return { background: false, screenWithoutPerson: false }; }, 1000);
    expect(caption).toBe("A person sits on a couch.");
  });

  test("does not switch off an ignored TV direction", async () => {
    ignoreDirection(1);
    const result = await automaticTvDirectionDropForTurn({ ...input, scene: personOnTheCouch }, background, 1000);
    expect(result.drop).toBe(true);
    expect(result.reason).toBe("direction");
  });

  test("a live face at the voice's direction still does", async () => {
    ignoreDirection(1);
    const result = await automaticTvDirectionDropForTurn({ ...input, scene: personOnTheCouch, sourceEvidence: faceAtVoice }, background, 1000);
    expect(result.drop).toBe(false);
  });

  test("does not stop the robot learning where the TV is, and does not erase what it learned", async () => {
    for (let i = 0; i < 10; i++) await automaticTvDirectionDropForTurn({ ...input, scene: emptyRoom }, background, i * 30_000);
    // Someone sits down to watch: the learned direction must survive, and a short line from it is dropped by direction.
    const watching = await automaticTvDirectionDropForTurn({ ...input, scene: personOnTheCouch }, background, 300_000);
    expect(watching.drop).toBe(true);
    const next = await automaticTvDirectionDropForTurn({ ...input, scene: personOnTheCouch }, background, 330_000);
    expect(next.reason).toBe("direction");
  });
});
