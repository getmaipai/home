// NAME-TO: a question that starts with the robot's name and goes straight to "you" is for the robot. It is answered by rule; it is not left to the
// small judge, whose absence or slowness left it without a word. A line about the robot that starts the same way is still not answered.
import { describe, expect, test } from "bun:test";
import { makeRig } from "@/lib/duplexSpokenRig";

describe("a name said to the robot as a question", () => {
  for (const line of ["Rivet can you tell me a joke", "Rivet do you know what day it is", "Rivet will you sing a song", "Rivet are you awake", "Rivet did you hear that", "Rivet could you turn it down a little", "Rivet would you tell my dad a joke", "Rivet have you seen my keys", "Rivet should I wear a coat", "Rivet can I ask you something"]) {
    test(`is answered with no judge: ${line}`, async () => {
      const rig = makeRig();
      const record = await rig.say(line);
      expect(record?.outcome).toBe("answered");
      rig.close();
    });
  }
  for (const line of ["Rivet is so cute", "Rivet was talking earlier", "Rivet can't hear us", "Rivet did it again", "Rivet is the best robot"]) {
    test(`about the robot, still not answered: ${line}`, async () => {
      const rig = makeRig();
      const record = await rig.say(line);
      expect(record?.outcome).not.toBe("answered");
      rig.close();
    });
  }
});
