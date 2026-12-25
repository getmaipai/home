// VOLUME-SPOKEN-01: a spoken volume request reaches the robot as a volume command and the robot says only what happened. Through the real session and gate.
import { describe, expect, test } from "bun:test";
import { makeRig } from "@/lib/duplexSpokenRig";

const says = (rig: ReturnType<typeof makeRig>): string[] => rig.sent.flatMap((m) => (m instanceof Uint8Array || m.type !== "transcript" || m.role !== "assistant" ? [] : [m.text]));
const volumeCommands = (rig: ReturnType<typeof makeRig>) => rig.sent.filter((m) => !(m instanceof Uint8Array) && m.type === "command" && (m as { name?: string }).name === "volume") as Array<{ command_id: string; level: number }>;

describe("a spoken volume request", () => {
  for (const [line, id, say] of [
    ["Rivet turn it up a little", "volume_up", "Okay, louder."],
    ["Rivet make it louder", "volume_up", "Okay, louder."],
    ["Rivet turn the sound up", "volume_up", "Okay, louder."],
    ["Rivet go quieter", "volume_down", "Okay, quieter."],
    ["Rivet make it quieter", "volume_down", "Okay, quieter."],
    ["Rivet bring the volume down", "volume_down", "Okay, quieter."],
  ] as const) {
    test(`${line}: the robot gets ${id} and says what it did`, async () => {
      const rig = makeRig();
      await rig.say(line);
      const sent = volumeCommands(rig);
      expect(sent.map((c) => c.command_id)).toEqual([id]);
      expect(says(rig)).toEqual([say]);
      rig.close();
    });
  }
});

describe("a person who cannot hear the robot, or finds it too loud (VOICE-FEEDBACK-01)", () => {
  const TREE = "The tallest tree is a redwood.";
  for (const line of ["Rivet I can't hear you", "Rivet it's too quiet", "Rivet speak up", "Rivet you're too quiet", "Rivet I can not hear you very well"]) {
    test(`${line}: one step louder and the last words again`, async () => {
      const rig = makeRig();
      await rig.say("Rivet what is the tallest tree");
      await rig.say(line);
      expect(volumeCommands(rig).map((c) => c.command_id)).toEqual(["volume_up"]);
      expect(says(rig)).toEqual([TREE, TREE]);
      rig.close();
    });
  }
  for (const line of ["Rivet it's too loud", "Rivet you're shouting", "Rivet quiet down", "Rivet not so loud"]) {
    test(`${line}: one step quieter, no repeat`, async () => {
      const rig = makeRig();
      await rig.say("Rivet what is the tallest tree");
      await rig.say(line);
      expect(volumeCommands(rig).map((c) => c.command_id)).toEqual(["volume_down"]);
      expect(says(rig)).toEqual([TREE, "Okay, quieter."]);
      rig.close();
    });
  }
  test("a line about the room is not a volume request", async () => {
    const rig = makeRig();
    await rig.say("Rivet it's too quiet in here");
    expect(volumeCommands(rig)).toEqual([]);
    rig.close();
  });
  test("nothing said yet: louder, with the plain confirmation", async () => {
    const rig = makeRig();
    await rig.say("Rivet I can't hear you");
    expect(volumeCommands(rig).map((c) => c.command_id)).toEqual(["volume_up"]);
    expect(says(rig)).toEqual(["Okay, louder."]);
    rig.close();
  });
});
