// Demo mode: a spoken command lets people talk to one robot without saying its name ("demo mode on"), and another
// puts the rule back ("demo mode off"). It lasts until it is turned off or the robot sleeps, and is never saved.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people, settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { isSleepRequest } from "@/lib/duplexSession";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { parseRobotCommand } from "@/lib/robotCommands";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import { __resetDemoModeForTests, demoModeOn, noteRobotActivity, parseDemoCommand, runDemoCommand, setDemoMode } from "@/lib/robotDemoMode";
import { __resetSettingsCacheForTests, getDeviceSettingValue } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { resetDb } from "./reset-db";

const DEVICE = "demo-test-robot";

function setDevice(deviceId: string, key: string, value: unknown): void {
  const text = JSON.stringify(value);
  db.insert(settingsValues).values({ scope: `device:${deviceId}`, key, value: text, setBy: null, hlc: "20261216T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: text } }).run();
  __resetSettingsCacheForTests();
}
function addPerson(id: string, role: string) {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).all().find((person) => person.id === id)!;
}
function addRobot(id: string, personId: string, controls: "child" | "teen" | "adult"): void {
  const now = new Date().toISOString();
  db.insert(devices).values({ id, kind: "robot", name: "Reachy", personId, createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  setDevice(id, "robot.controls", controls);
  setDevice(id, ROBOT_ADDRESSED_KEY, true);
}

beforeEach(() => { __resetDemoModeForTests(); resetOfferStates(); clearAttentionStates(); });
afterEach(() => {
  __resetDemoModeForTests();
  db.delete(settingsValues).where(eq(settingsValues.scope, `device:${DEVICE}`)).run();
  __resetSettingsCacheForTests();
});

describe("what counts as a demo mode command", () => {
  const on = ["demo mode on", "Demo mode on.", "Reachy, demo mode on", "Richie turn on demo mode please", "turn demo mode on", "start demo mode", "enter demo mode", "go into demo mode", "hey Reachy, can you turn on demo mode", "switch on demo mode", "demo mode on please"];
  const off = ["demo mode off", "Demo mode off.", "Reachy, demo mode off", "turn off demo mode", "turn demo mode off", "stop demo mode", "exit demo mode", "end demo mode", "leave demo mode", "okay Richie, turn off demo mode please", "switch off demo mode"];
  for (const line of on) test(`on: ${line}`, () => expect(parseDemoCommand(line, ["Reachy"])).toBe("on"));
  for (const line of off) test(`off: ${line}`, () => expect(parseDemoCommand(line, ["Reachy"])).toBe("off"));
  const natural = {
    on: ["Reachy, start always listening.", "start always listening", "Reachy start listening all the time", "turn on always listening", "always listening on", "keep listening", "Reachy, keep on listening please", "stay listening", "always listen", "listen all the time", "don't stop listening", "you can keep listening now", "keep listening to us", "from now on, keep listening"],
    off: ["Reachy, stop always listening.", "stop always listening", "stop listening all the time", "turn off always listening", "always listening off", "stop listening", "you can stop listening now", "okay Reachy, you can stop listening", "only answer when I say your name", "only answer me when I say your name", "Reachy, only respond if we say your name", "only listen when I say Reachy"],
  };
  for (const line of natural.on) test(`on: ${line}`, () => expect(parseDemoCommand(line, ["Reachy"])).toBe("on"));
  for (const line of natural.off) test(`off: ${line}`, () => expect(parseDemoCommand(line, ["Reachy"])).toBe("off"));
  test("none of them is a sleep request or a robot command, and those stay what they were", () => {
    for (const line of [...natural.on, ...natural.off]) {
      expect(isSleepRequest(line, ["Reachy"])).toBe(false);
      expect(parseRobotCommand(line, ["Reachy"])).toBeNull();
    }
    for (const line of ["go to sleep", "stop talking", "be quiet", "stop moving"]) expect(parseDemoCommand(line, ["Reachy"])).toBeNull();
  });
  const talk = ["are you always listening", "stop listening to that song", "I was listening to the radio", "keep listening to this album, it gets better", "don't keep listening"];
  for (const line of talk) test(`not a command: "${line}"`, () => expect(parseDemoCommand(line, ["Reachy"])).toBeNull());
  const neither = ["what is demo mode", "demo mode", "I turned demo mode on yesterday at work and it was great", "is demo mode on", "the demo went well", "turn on the lights", ""];
  for (const line of neither) test(`not a command: "${line}"`, () => expect(parseDemoCommand(line, ["Reachy"])).toBeNull());
});

describe("turning demo mode on and off", () => {
  test("on says one short line, sends the body nothing and is remembered for this robot only", () => {
    const out = runDemoCommand("on", { deviceId: DEVICE, mayTurnOn: true });
    expect(out).toEqual({ say: "Okay, I'll keep listening. You don't need to say my name.", messages: [] });
    expect(demoModeOn(DEVICE)).toBe(true);
    expect(demoModeOn("some-other-robot")).toBe(false);
  });
  test("off puts the rule back", () => {
    setDevice(DEVICE, ROBOT_ADDRESSED_KEY, true);
    setDemoMode(DEVICE, true);
    const out = runDemoCommand("off", { deviceId: DEVICE, mayTurnOn: false });
    expect(out).toEqual({ say: "Okay, I'll only answer when you say my name.", messages: [] });
    expect(demoModeOn(DEVICE)).toBe(false);
  });
  test("off never claims a name rule the robot does not have", () => {
    setDevice(DEVICE, ROBOT_ADDRESSED_KEY, false);
    const out = runDemoCommand("off", { deviceId: DEVICE, mayTurnOn: true });
    expect(out.say).toBe("Okay, but this robot is still set to answer without its name. Turn on Answer only when spoken to in its settings.");
  });
  test("a robot that may not turn it on says why and what to do, and stays as it was", () => {
    const out = runDemoCommand("on", { deviceId: DEVICE, mayTurnOn: false });
    expect(out).toEqual({ say: "I can't keep listening here. An adult can turn that on for a robot set to adult controls.", messages: [] });
    expect(demoModeOn(DEVICE)).toBe(false);
  });
  test("it ends when the robot reports that it is asleep, and an awake report leaves it on", () => {
    setDemoMode(DEVICE, true);
    noteRobotActivity(DEVICE, "awake");
    expect(demoModeOn(DEVICE)).toBe(true);
    noteRobotActivity(DEVICE, "asleep");
    expect(demoModeOn(DEVICE)).toBe(false);
  });
});

describe("demo mode and the addressed gate", () => {
  test("while demo mode is on the gate judges nothing, and the saved setting is not changed", () => {
    setDevice(DEVICE, ROBOT_ADDRESSED_KEY, true);
    const gate = makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], now: () => 1_000_000, log: () => undefined, personId: "person" });
    expect(gate.on()).toBe(true);
    expect(gate.decideSync({ text: "what time is it" })?.verdict).not.toBe("answer");
    setDemoMode(DEVICE, true);
    expect(gate.on()).toBe(false);
    expect(gate.decideSync({ text: "what time is it" })).toBeNull();
    expect(getDeviceSettingValue(DEVICE, ROBOT_ADDRESSED_KEY)).toBe(true);
    setDemoMode(DEVICE, false);
    expect(gate.on()).toBe(true);
  });
});

describe("demo mode in a robot's voice session", () => {
  afterEach(() => { resetDb(); __resetSettingsCacheForTests(); });
  const runTurn = (() => Promise.resolve({ ok: false })) as never;

  test("an adult's robot with adult controls takes the command with no name said, gate on or off", () => {
    const actor = addPerson("person-sage", "adult");
    addRobot("robot-sage", actor.id, "adult");
    const deps = makeDuplexDeps(actor, runTurn, "robot-sage");
    // The gate is on and the line has no name in it: it must still get through.
    expect(deps.utteranceGate!({ text: "demo mode on" })).toBe("allow");
    expect(deps.robotCommand!("demo mode on")?.say).toBe("Okay, I'll keep listening. You don't need to say my name.");
    expect(demoModeOn("robot-sage")).toBe(true);
    expect(deps.utteranceGate!({ text: "what time is it" })).toBe("allow");
    expect(deps.robotCommand!("Reachy, demo mode off")?.say).toBe("Okay, I'll only answer when you say my name.");
    expect(demoModeOn("robot-sage")).toBe(false);
    expect(deps.utteranceGate!({ text: "what time is it" })).not.toBe("allow");
    // Off again while it is already off still answers, so the command works either way.
    expect(deps.utteranceGate!({ text: "turn off demo mode" })).toBe("allow");
    expect(deps.robotCommand!("turn off demo mode")?.say).toBe("Okay, I'll only answer when you say my name.");
  });

  test("a robot with child controls refuses to turn it on", () => {
    const actor = addPerson("person-marlow", "adult");
    addRobot("robot-marlow", actor.id, "child");
    const deps = makeDuplexDeps(actor, runTurn, "robot-marlow");
    expect(deps.robotCommand!("demo mode on")?.say).toBe("I can't keep listening here. An adult can turn that on for a robot set to adult controls.");
    expect(demoModeOn("robot-marlow")).toBe(false);
  });

  test("a child's robot refuses even with adult controls", () => {
    const actor = addPerson("person-pippa", "child");
    addRobot("robot-pippa", actor.id, "adult");
    const deps = makeDuplexDeps(actor, runTurn, "robot-pippa");
    expect(deps.robotCommand!("demo mode on")?.say).toBe("I can't keep listening here. An adult can turn that on for a robot set to adult controls.");
    expect(demoModeOn("robot-pippa")).toBe(false);
  });

  test("a sleep request ends demo mode", () => {
    const actor = addPerson("person-nova", "adult");
    addRobot("robot-nova", actor.id, "adult");
    const deps = makeDuplexDeps(actor, runTurn, "robot-nova");
    deps.robotCommand!("demo mode on");
    expect(demoModeOn("robot-nova")).toBe(true);
    deps.utteranceGate!({ text: "Reachy, go to sleep." });
    expect(demoModeOn("robot-nova")).toBe(false);
  });
});
