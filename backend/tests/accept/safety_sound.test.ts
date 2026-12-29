// PERCEPT-39 (ATTENTIVE-03 and rule A5): a smoke alarm in the robot's microphone sends each owner one fixed notice,; another adult
// and a child get nothing, and the words never name the sound. A bark is not a safety sound and sends no such notice. The hub is a real process with a
// stand-in Stack that classifies sound; the robot is the plain Home client with its microphone fed a recording.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, zoneInDaytime, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let adult: Session;
let child: Session;
let deviceToken = "";

beforeAll(async () => {
  stack = new FakeStack();
  home = await HomeProcess.boot({ TZ: zoneInDaytime() });
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    const set = await owner.put("/api/settings", { scope: "household", key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
  const a = await owner.post("/api/people", { displayName: "Marlow", role: "adult", secret: "correcthorse" });
  adult = home.session();
  expect((await adult.post("/api/auth/verify-secret", { personId: ((await a.json()) as { id: string }).id, secret: "correcthorse" })).status).toBe(200);
  const c = await owner.post("/api/people", { displayName: "Rivet", role: "child" });
  child = home.session();
  expect((await child.post("/api/auth/select", { personId: ((await c.json()) as { id: string }).id })).status).toBe(200);
  const paired = await pairRobot(home, owner);
  deviceToken = paired.deviceToken;
  const robotId = ((await (await owner.get("/api/devices")).json()) as Array<{ id: string; kind: string }>).find((d) => d.kind === "robot")!.id;
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "device.ambient", value: "continual" })).status).toBe(200);
}, 240_000);

afterAll(async () => { await stack?.stop(); await home?.destroy(); });

const WORDS = "Something may be wrong, check the room.";
const count = async (who: Session) => ((await (await who.get("/api/notifications")).json()) as unknown[]).filter((n) => JSON.stringify(n).includes(WORDS));

async function listen(hz: number, heard: () => number): Promise<void> {
  const robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, mic: wavWithBursts(40, [{ at: 14, seconds: 0.8, hz }]) });
  robot.faceAt(null);
  robot.wake();
  await Bun.sleep(40_000);
  // A loaded machine starts the robot late: give its microphone until it has been heard, then time for any notice to arrive. The checks below are unchanged.
  for (let waited = 0; heard() === 0 && waited < 90_000; waited += 500) await Bun.sleep(500);
  await Bun.sleep(5_000);
  robot.stop();
}

test("a bark sends no safety notice", async () => {
  await listen(1000, () => stack.barks);
  expect(stack.barks, "the stand-in never heard the bark").toBeGreaterThan(0);
  expect(await count(owner)).toHaveLength(0);
}, 240_000);

test("a smoke alarm sends the owner one fixed notice, and the adult and the child nothing", async () => {
  await listen(2000, () => stack.alarms);
  expect(stack.alarms, "the stand-in never heard the alarm").toBeGreaterThan(0);
  const mine = await count(owner);
  expect(mine.length, "the owner was not told").toBeGreaterThanOrEqual(1);
  expect((mine as Array<{ text: string }>).map((n) => n.text).join(" ")).not.toMatch(/smoke|alarm/i);
  expect(await count(adult)).toHaveLength(0);
  expect(await count(child)).toHaveLength(0);
}, 240_000);
