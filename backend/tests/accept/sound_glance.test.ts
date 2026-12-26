// G02: a bark in the robot's microphone makes it glance toward the source and come back. The hub is a real process with a stand-in Stack that
// classifies sound; the robot is the real Home voice client with its body helper against a stand-in robot library; the test reads the head
// targets the robot library received.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let robot: RobotProcess;
let speaker: RobotProcess;
let deviceToken = "";
const BARK_AT = 14;                                            // seconds after the robot's microphone starts

beforeAll(async () => {
  stack = new FakeStack();
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  const paired = await pairRobot(home, owner);
  const devices = (await (await owner.get("/api/devices")).json()) as Array<{ id: string; kind: string }>;
  const device = devices.find((d) => d.kind === "robot");
  expect(device, JSON.stringify(devices)).toBeDefined();
  expect((await owner.put("/api/settings", { scope: `device:${device!.id}`, key: "device.ambient", value: "continual" })).status).toBe(200);
  expect((await owner.put("/api/settings", { scope: `device:${device!.id}`, key: "robot.answer_when_addressed", value: false })).status).toBe(200); // the spoken line never says the robot's name
  deviceToken = paired.deviceToken;
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken: paired.deviceToken, mic: wavWithBursts(60, [{ at: BARK_AT, seconds: 0.6 }]) });
}, 240_000);

afterAll(async () => { robot?.stop(); speaker?.stop(); await stack?.stop(); await home?.destroy(); });

test("a bark in the microphone: the hub hears it, the head glances toward it and is back within 6 seconds", async () => {
  robot.wake();
  await Bun.sleep((BARK_AT - 2) * 1000);
  robot.soundFrom(0.8708);                                       // the bark comes from 40 degrees to the left
  const until = Date.now() + 50_000;
  while (stack.barks === 0 && Date.now() < until) await Bun.sleep(250);
  expect(stack.barks, robot.lines.join("\n")).toBeGreaterThan(0);
  const heardAt = Date.now() / 1000;
  await Bun.sleep(12_000);
  const poses = robot.poses().filter((p) => p.call === "set_target");
  const moving = poses.filter((p) => Math.abs(p.head_yaw_deg) > 8);
  expect(moving.length, "the head never looked toward the sound").toBeGreaterThan(0);
  expect(Math.max(...poses.map((p) => Math.abs(p.head_yaw_deg)))).toBeLessThan(45);
  const out = moving[0]!.t, back = poses.find((p) => p.t > out && Math.abs(p.head_yaw_deg) < 5);
  expect(back, "the head never came back").toBeDefined();
  expect(back!.t - out, `the head stayed turned for ${(back!.t - out).toFixed(1)} s`).toBeLessThan(6);
  void heardAt;
}, 180_000);

test("the same bark while the robot is speaking: no glance, and the hub never even listens for it", async () => {
  robot.stop();
  stack.ttsSeconds = 9;                                           // a long reply
  stack.heard = { text: "Hello there, tell me something nice today", language: "en", confidence: 0.95 };
  const barksBefore = stack.barks;
  // the person speaks at 4 s, Home answers for about 9 s, and a bark sounds in the microphone at 9 s, in the middle of the answer
  speaker = await RobotProcess.start({ homeUrl: home.base, deviceToken, mic: wavWithBursts(40, [{ at: 4, seconds: 1.5, hz: 300 }, { at: 9, seconds: 0.6 }]) });
  speaker.soundFrom(Math.PI / 2);                                 // the person speaks from straight ahead, and a face is there, so waking turns nowhere and scans nothing
  speaker.faceAt(0);
  speaker.wake();
  await Bun.sleep(8_000);
  speaker.soundFrom(0.8708);                                      // the bark comes from 40 degrees to the left, while the robot is speaking
  await Bun.sleep(24_000);
  const yaws = speaker.poses().filter((p) => p.call === "set_target").map((p) => p.head_yaw_deg);
  expect(speaker.speakerBytes(), "the robot never spoke").toBeGreaterThan(48_000);
  expect(stack.barks, "the bark was classified while the robot was speaking").toBe(barksBefore);
  expect(Math.max(0, ...yaws.map((y) => Math.abs(y))), "the head moved toward the bark").toBeLessThan(8);
}, 240_000);
