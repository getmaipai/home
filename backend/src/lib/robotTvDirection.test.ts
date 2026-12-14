import { describe, expect, test } from "bun:test";
import { isTvCalibrationPhrase, matchesIgnoredTvDirection, shouldDropTvUtterance, wakePhrasePresent } from "./robotTvDirection";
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
  test("recognizes the wake phrase", () => {
    expect(wakePhrasePresent("Hey MaiPai, what time is it?" )).toBe(true);
    expect(wakePhrasePresent("Weather is nice today.")).toBe(false);
  });
});
