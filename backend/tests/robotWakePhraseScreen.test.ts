// A line that calls the robot by its name is the wake phrase. The screen check must not set it aside before the addressed gate reads the name:
// the gate's own rules then answer it, or make an offer when the place is marked as a loudspeaker (robotAddressed.ts decideByRules).
// Seen on a robot on 2027-01-01: a 36 character line was set aside as `source_screen` with no name check.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { automaticTvDirectionDropForTurn, tvDirectionDropForTurn } from "@/lib/robotTvDirection";
import { nameUse } from "@/lib/robotAddressed";
import type { PersonRow } from "@/types";

const actor = { id: "person-oliver", role: "adult" } as PersonRow;
const screen = { source: "screen" };
const base = { source: screen, deviceId: "test-robot-wake", sourceDirectionRad: 1, actor, robotTalking: true };
const never = async () => { throw new Error("the content judge must not be asked about a line that names the robot"); };

describe("a line that names the robot is not set aside as a screen", () => {
  test("the screen check keeps a line that addresses the robot by name", () => {
    const text = "Hey Reachy, turn on the light";
    expect(nameUse(text, ["Reachy Mini"])).toBe("address");
    expect(tvDirectionDropForTurn({ ...base, text, addressedByName: true }).drop).toBe(false);
  });
  test("a screen line without the name is still set aside", () => {
    expect(tvDirectionDropForTurn({ ...base, text: "Turn on the light" }).drop).toBe(true);
    expect(tvDirectionDropForTurn({ ...base, text: "Turn on the light", addressedByName: false }).drop).toBe(true);
  });
  test("the automatic check keeps it too, and never sends its words to the content judge", async () => {
    const long = "Hey Reachy, please turn on the light in the upstairs hallway and then tell me what the weather is";
    const result = await automaticTvDirectionDropForTurn({ ...base, source: { source: "unknown" }, text: long, addressedByName: true }, never as never, 1_000);
    expect(result.drop).toBe(false);
    expect((await automaticTvDirectionDropForTurn({ ...base, text: "Hey Reachy, turn on the light", addressedByName: true }, never as never, 2_000)).drop).toBe(false);
  });
  test("the name does not let a screen teach the robot to ignore a direction", () => {
    expect(tvDirectionDropForTurn({ ...base, text: "ignore the TV", addressedByName: true }).calibration).toBeNull();
  });
  test("the robot's two-way gate tells the screen check when a live line names the robot", () => {
    const source = readFileSync(join(import.meta.dir, "../src/lib/duplexDeps.ts"), "utf8");
    expect(source).toContain("addressedByName: hasWakePhrase(input.text, robotNames()) || (!input.overheard && nameUse(input.text, robotNames()) === \"address\")");
  });
  test("the turn record says how the name was read in a line the robot did not answer, as one token", () => {
    const source = readFileSync(join(import.meta.dir, "../src/lib/duplexDeps.ts"), "utf8");
    expect(source).toContain("reason: `name:${nameUse(text, robotNames())}`");
  });
});
