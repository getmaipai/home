// G04: the robot wakes to a voice 40 degrees to its left and a person stands 25 degrees to its left: the head ends within 8 degrees of the
// person and keeps following when the person moves. The hub is a real process; the robot is the real voice client and body helper against
// the stand-in robot library; the stand-in daemon's face tracker reports the person from wherever the head points.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let deviceToken = "";
let cookie = "";
let robot: RobotProcess | undefined;
// A tiny valid JPEG: the stand-in camera shows it, and the stand-in Stack's look answers by what the test scripted, not by the pixels.
const PICTURE = Uint8Array.from(Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64"));
const promptsOf = () => stack.requests().map((r: any) => JSON.stringify(r.messages ?? r.body?.messages ?? r));

beforeAll(async () => {
  stack = new FakeStack();
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  const paired = await pairRobot(home, owner);
  deviceToken = paired.deviceToken;
  cookie = paired.cookie;
}, 240_000);

afterAll(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

const lastYaw = (r: RobotProcess) => r.poses().filter((p) => p.call === "set_target").at(-1)?.head_yaw_deg ?? 0;

test("a voice at 40 degrees left and a person at 25 left: the head settles on the person and follows them", async () => {
  // A question about seeing: Home gives the model the camera line only on a turn about what the robot sees, or a greeting.
  stack.heard = { text: "Hey robot, can you see me", language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: 0.8708, speechAtStart: true, mic: wavWithBursts(60, [{ at: 1, seconds: 1.8, hz: 300 }]) });
  robot.see(PICTURE);
  robot.faceAt(25);
  const before1 = stack.requests().length;
  robot.wake();
  await Bun.sleep(22_000);
  expect(Math.abs(lastYaw(robot) - 25), `the head ended at ${lastYaw(robot).toFixed(1)} degrees`).toBeLessThan(8);
  robot.faceAt(5);                                                 // the person walks to the middle
  await Bun.sleep(12_000);
  const seen = promptsOf().slice(before1).filter((p) => p.includes("People in view"));
  expect(seen.some((p) => p.includes("People in view: 1")), "with a person in front of it Home never told the model someone was in view").toBe(true);
  expect(Math.abs(lastYaw(robot) - 5), `after the person moved the head was at ${lastYaw(robot).toFixed(1)} degrees`).toBeLessThan(8);
}, 240_000);

test("the same voice in an empty room: Home is told nobody is in view, and the reply makes no claim to see anyone", async () => {
  robot!.stop();
  const before = stack.requests().length;
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: 0.8708, speechAtStart: true, mic: wavWithBursts(60, [{ at: 1, seconds: 1.8, hz: 300 }]) });
  robot.see(PICTURE);
  robot.faceAt(null);                                              // the finder sees nobody
  robot.wake();
  await Bun.sleep(25_000);
  const turn = promptsOf().slice(before).filter((p) => p.includes("People in view"));
  expect(turn.length, "Home never described the room to the model\n" + robot!.lines.filter((l) => /scene|vision|picture|look/i.test(l)).slice(-15).join("\n") + "\n" + stack.paths.filter((p) => !p.includes("speech")).join("\n") + "\n" + promptsOf().slice(before).map((p) => p.slice(0, 300)).join("\n--\n")).toBeGreaterThan(0);
  expect(turn.every((p) => p.includes("People in view: 0")), "Home told the model someone was in view in an empty room").toBe(true);
  expect(stack.spoken.map((s) => s.text).join(" ").toLowerCase()).not.toMatch(/i can see you|i see you/);
}, 240_000);
