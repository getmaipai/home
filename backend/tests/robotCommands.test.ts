import { describe, expect, test } from "bun:test";

import { ROBOT_COMMAND_IDS, parseRobotCommand, runRobotCommand, VOLUME_FLOOR, VOLUME_STEP } from "@/lib/robotCommands";

const ids = (text: string, names: string[] = ["Reachy"]) => parseRobotCommand(text, names)?.id ?? null;

describe("robot voice commands: clear forms", () => {
  test("volume down", () => {
    for (const t of ["lower your volume", "Reachy, lower your volume.", "turn your volume down", "volume down", "quieter", "a bit quieter please", "be quieter", "turn it down", "can you speak more quietly", "decrease the volume", "reduce your volume"]) expect(ids(t)).toBe("volume_down");
  });
  test("volume up", () => {
    for (const t of ["raise your volume", "Reachy, louder", "turn your volume up", "volume up", "speak up", "a little louder", "increase your volume", "turn it up", "can you be louder"]) expect(ids(t)).toBe("volume_up");
  });
  test("volume set", () => {
    expect(parseRobotCommand("volume 50%", ["Reachy"])).toMatchObject({ id: "volume_set", level: 50 });
    expect(parseRobotCommand("set your volume to 60 percent", ["Reachy"])).toMatchObject({ id: "volume_set", level: 60 });
    expect(parseRobotCommand("volume to 80", ["Reachy"])).toMatchObject({ id: "volume_set", level: 80 });
    expect(parseRobotCommand("Reachy, volume at 100", ["Reachy"])).toMatchObject({ id: "volume_set", level: 100 });
  });
  test("turn and look", () => {
    expect(ids("turn around")).toBe("turn_around");
    expect(ids("Reachy, turn around please")).toBe("turn_around");
    expect(ids("look at me")).toBe("look_at_me");
    expect(ids("over here")).toBe("look_at_me");
    expect(ids("face me")).toBe("look_at_me");
    expect(ids("look left")).toBe("look_left");
    expect(ids("look to the right")).toBe("look_right");
    expect(ids("Reachy look up")).toBe("look_up");
    expect(ids("look down")).toBe("look_down");
    expect(ids("face front")).toBe("face_front");
    expect(ids("come back")).toBe("face_front");
    expect(ids("look forward")).toBe("face_front");
  });
  test("hold still and be quiet", () => {
    for (const t of ["stop moving", "hold still", "Reachy, freeze", "stay still"]) expect(ids(t)).toBe("hold_still");
    for (const t of ["be quiet", "stop talking", "quiet please", "Reachy, hush"]) expect(ids(t)).toBe("be_quiet");
  });
  test("the name of the robot is peeled in any spelling the transcriber uses", () => {
    expect(ids("Richie, look left", ["Reachy", "Richie"])).toBe("look_left");
  });
});

describe("robot voice commands: not a command", () => {
  test("talk about the same words is left alone", () => {
    const misses = [
      "can you turn the volume down on the TV",
      "turn the television up",
      "the music is too loud",
      "I told him to turn around",
      "he should look left before crossing",
      "look at me when I am talking to you young man",
      "what is the volume of a cube",
      "volume 3 of the encyclopedia",
      "stop moving the chairs around",
      "turn around and tell me the weather",
      "it is quiet in here",
      "quietly",
      "",
      "   ",
      "go to sleep",
      "look at the weather for tomorrow",
      "don't look at me",
      "do not turn around",
    ];
    for (const t of misses) expect(ids(t)).toBeNull();
  });
  test("a volume number outside 0 to 100 is not a command", () => {
    expect(ids("volume 500")).toBeNull();
  });
});

describe("running a command", () => {
  const vol = (current: number) => {
    const writes: number[] = [];
    return { writes, ctx: { currentVolume: () => current, setVolume: (n: number) => { writes.push(n); return true; } } };
  };
  test("ids are the spec'd list", () => {
    expect(ROBOT_COMMAND_IDS).toEqual(["volume_up", "volume_down", "volume_set", "turn_around", "look_at_me", "look_left", "look_right", "look_up", "look_down", "hold_still", "face_front", "be_quiet", "say_again", "be_quiet_for", "talk_again", "mute"]);
  });
  test("volume goes down 10 points through the setting and the robot is told the level", () => {
    const v = vol(70);
    const out = runRobotCommand({ id: "volume_down" }, v.ctx);
    expect(v.writes).toEqual([70 - VOLUME_STEP]);
    expect(out.say).toBe("Okay, quieter.");
    expect(out.messages).toEqual([{ type: "command", name: "volume", command_id: "volume_down", level: 60 }]);
  });
  test("volume up caps at 100 and says so", () => {
    const v = vol(95);
    const out = runRobotCommand({ id: "volume_up" }, v.ctx);
    expect(v.writes).toEqual([100]);
    expect(out.say).toBe("Okay, louder.");
    const top = vol(100);
    const again = runRobotCommand({ id: "volume_up" }, top.ctx);
    expect(top.writes).toEqual([]);
    expect(again.say).toBe("That is as loud as I go.");
    expect(again.messages).toEqual([]);
  });
  test("volume never goes under the floor", () => {
    const v = vol(25);
    expect(runRobotCommand({ id: "volume_down" }, v.ctx).messages[0]).toMatchObject({ level: VOLUME_FLOOR });
    const low = vol(VOLUME_FLOOR);
    const out = runRobotCommand({ id: "volume_down" }, low.ctx);
    expect(low.writes).toEqual([]);
    expect(out.say).toBe("That is as quiet as I go.");
  });
  test("set rounds to 5 and clamps to the floor", () => {
    const a = vol(70);
    expect(runRobotCommand({ id: "volume_set", level: 53 }, a.ctx).messages[0]).toMatchObject({ level: 55 });
    const b = vol(70);
    expect(runRobotCommand({ id: "volume_set", level: 5 }, b.ctx).messages[0]).toMatchObject({ level: VOLUME_FLOOR });
  });
  test("when the person may not change the volume nothing is sent", () => {
    const out = runRobotCommand({ id: "volume_down" }, { currentVolume: () => 70, setVolume: () => false });
    expect(out.messages).toEqual([]);
    expect(out.say).toBe("I can't change my volume for you.");
  });
  test("turn and look moves are slow and capped at 30 degrees a second", () => {
    const ctx = vol(70).ctx;
    expect(runRobotCommand({ id: "turn_around" }, ctx).messages).toEqual([{ type: "command", name: "turn", command_id: "turn_around", yaw_deg: 180, max_deg_per_s: 30 }]);
    expect(runRobotCommand({ id: "look_left" }, ctx).messages).toEqual([{ type: "command", name: "look_direction", command_id: "look_left", direction: "left", yaw_deg: 45, pitch_deg: 0, max_deg_per_s: 30 }]);
    expect(runRobotCommand({ id: "look_up" }, ctx).messages[0]).toMatchObject({ direction: "up", pitch_deg: -20, yaw_deg: 0 });
    expect(runRobotCommand({ id: "face_front" }, ctx).messages).toEqual([{ type: "command", name: "face_front", command_id: "face_front", max_deg_per_s: 30 }]);
    expect(runRobotCommand({ id: "hold_still" }, ctx).messages).toEqual([{ type: "command", name: "hold_still", command_id: "hold_still", seconds: 120 }]);
    expect(runRobotCommand({ id: "look_at_me" }, ctx).messages).toEqual([{ type: "command", name: "look_at_speaker", command_id: "look_at_me" }]);
    for (const id of ["turn_around", "look_left", "look_right", "look_up", "look_down", "face_front"] as const) {
      expect((runRobotCommand({ id }, ctx).messages[0] as { max_deg_per_s: number }).max_deg_per_s).toBeLessThanOrEqual(30);
    }
  });
  test("be quiet sends nothing to the body", () => {
    const out = runRobotCommand({ id: "be_quiet" }, vol(70).ctx);
    expect(out.messages).toEqual([]);
    expect(out.say).toBe("Okay.");
  });
  test("say again exact phrases repeat without a volume change", () => {
    for (const line of ["what did you say", "what did you just say", "what were you saying", "say that again", "repeat that"]) {
      expect(parseRobotCommand(line)?.id).toBe("say_again");
      expect(parseRobotCommand(`${line} about the weather`)).toBeNull();
    }
    const out = runRobotCommand({ id: "say_again", repeat: true }, vol(70).ctx);
    expect(out).toEqual({ say: "Okay.", messages: [], repeatLast: true });
  });
});
