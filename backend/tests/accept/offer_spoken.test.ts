// PERCEPT-32 and PERCEPT-61: a bark in the robot's microphone earns one offer for the robot's adult owner, and the robot's Home session says it.
// The hub is a real process with a stand-in Stack that classifies sound and speaks; the robot is the whole MaiPai Agent against a stand-in robot
// library. With the robot's ambient listening off the same bark is not heard and nothing is said.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, zoneWhereItIs, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let deviceToken = "";
let robotId = "";
let robot: RobotProcess | undefined;
let trail = "";
const BARK_AT = 14;

beforeAll(async () => {
  stack = new FakeStack();
  home = await HomeProcess.boot({ TZ: zoneWhereItIs(12) });          // noon where the hub thinks it is: outside quiet hours
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  deviceToken = (await pairRobot(home, owner)).deviceToken;
  const ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string; role?: string }>).find((p) => p.role === "owner")!.id;
  for (const [scope, key, value] of [[`person:${ownerId}`, "person.robot.may_address", true]] as const) {
    const set = await owner.put("/api/settings", { scope, key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
  robotId = ((await (await owner.get("/api/devices")).json()) as Array<{ id: string; kind: string }>).find((d) => d.kind === "robot")!.id;
  const allowed = await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.initiative.allowed_here", value: true });
  expect(allowed.status, await allowed.clone().text()).toBe(200);
}, 240_000);

afterAll(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

/** One robot session: the robot listens, a bark sounds at BARK_AT; returns what the Stack was asked to say during it. */
async function barkAndListen(): Promise<string> {
  const before = stack.spoken.length;
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, mic: wavWithBursts(40, [{ at: BARK_AT, seconds: 0.6 }]) });
  robot.faceAt(null);
  robot.wake();
  await Bun.sleep(40_000);
  robot.stop();
  return stack.spoken.slice(before).map((s) => s.text).join(" | ");
}

/** The whole agent starting later in a quiet room: whatever it says first is what Home queued for it. */
async function quietSession(): Promise<string> {
  const before = stack.spoken.length;
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, mic: wavWithBursts(90, []), full: true });
  robot.faceAt(null);
  await Bun.sleep(90_000);
  trail = robot.agentLog().split("\n").filter((l) => !/volume set to/.test(l)).slice(-20).join(" // ");
  robot.stop();
  return stack.spoken.slice(before).map((s) => s.text).join(" | ");
}

test("with ambient listening off a bark is not heard and the next session says no offer", async () => {
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "device.ambient", value: "none" })).status).toBe(200);
  const barksBefore = stack.barks;
  await barkAndListen();
  expect(stack.barks, "the bark was classified with ambient listening off").toBe(barksBefore);
  expect(await quietSession()).not.toMatch(/something at home|something for you/i);
}, 300_000);

test("with ambient listening on a bark earns an offer and the robot's next session says it", async () => {
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "device.ambient", value: "continual" })).status).toBe(200);
  const barksBefore = stack.barks;
  await barkAndListen();
  expect(stack.barks, "the hub never heard the bark").toBeGreaterThan(barksBefore);
  const said = await quietSession();
  expect(said, "the robot never said the offer; " + trail).toMatch(/something at home|something for you/i);
}, 300_000);
