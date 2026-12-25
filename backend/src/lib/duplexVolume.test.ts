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
