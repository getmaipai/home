// PERCEPT-35 and PERCEPT-36: a robot on the default buddy job that sees a dog come into view makes one offer to speak to its adult owner. The robot
// does not know who is in the room, so it says the plain line, "I have something for you", not the remark. With a television in the picture it stays quiet. The Stack's Look is a stand-in
// that names what a flat colour frame is said to show; everything else is the real hub and the whole agent.
import { afterAll, beforeAll, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, zoneInDaytime, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let deviceToken = "";
let robotId = "";
let robot: RobotProcess | undefined;
let trail = "";

/** A flat frame of one colour; the stand-in Look reads the colour as what is in the room. */
async function frame(rgb: [number, number, number]): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: 640, height: 360, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).jpeg().toBuffer());
}
const BROWN: [number, number, number] = [150, 100, 50];   // a dog
const BLUE: [number, number, number] = [30, 60, 200];     // a dog in front of a television
const GREEN: [number, number, number] = [30, 200, 30];    // an empty room

beforeAll(async () => {
  stack = new FakeStack(
    () => "A room.",
    async (path, req) => {
      if (!path.endsWith("/images/looks")) return undefined;
      const form = await req.formData();
      const jpeg = new Uint8Array(await (form.get("image") as unknown as Blob).arrayBuffer());
      const [r, g, b] = Array.from(await sharp(jpeg).resize(1, 1).raw().toBuffer());
      const dog = { label: "dog", count: 1, score: 0.9 };
      const objects = g! > r! && g! > b! ? [] : r! > b! ? [dog] : [dog, { label: "tv", count: 1, score: 0.9 }];
      return Response.json({ objects, scene: { light: "bright", tags: [], colours: [] }, cost: { ms: 1, tier: "fast" } });
    },
  );
  stack.vision = true;
  home = await HomeProcess.boot({ TZ: zoneInDaytime() });
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true], ["robot.initiative.tiers_spoken", "tier_1_2"]] as const) {
    const set = await owner.put("/api/settings", { scope: "household", key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
  deviceToken = (await pairRobot(home, owner)).deviceToken;
  robotId = ((await (await owner.get("/api/devices")).json()) as Array<{ id: string; kind: string }>).find((d) => d.kind === "robot")!.id;
  const ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string; role?: string }>).find((p) => p.role === "owner")!.id;
  for (const [scope, key, value] of [[`person:${ownerId}`, "person.robot.may_address", true], [`device:${robotId}`, "robot.initiative.allowed_here", true]] as const) {
    const set = await owner.put("/api/settings", { scope, key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
}, 240_000);

afterAll(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

/** The robot's camera shows a picture for a while with offers held back, then the whole agent starts with offers allowed and says whatever
 * Home queued. Returns what the Stack was asked to say meanwhile. */
async function sees(picture: Uint8Array): Promise<string> {
  const before = stack.spoken.length;
  const hold = async (allowed: boolean) => {
    const set = await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.initiative.allowed_here", value: allowed });
    expect(set.status, await set.clone().text()).toBe(200);
  };
  await hold(false);
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, mic: wavWithBursts(45, []) });
  robot.see(picture);
  robot.faceAt(null);
  robot.wake();
  await Bun.sleep(45_000);
  robot.stop();
  await hold(true);
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, mic: wavWithBursts(75, []), full: true });
  await Bun.sleep(75_000);
  trail = robot.agentLog().split("\n").filter((l) => !/volume set to/.test(l)).slice(-40).join(" // ").slice(-2500);
  robot.stop();
  return stack.spoken.slice(before).map((s) => s.text).join(" | ");
}

test("a dog in a room with a television is not remarked on", async () => {
  expect(await sees(await frame(BLUE))).not.toMatch(/something for you|your dog/i);
}, 300_000);

test("a dog coming into view earns one remark", async () => {
  await sees(await frame(GREEN));            // the dog leaves view, so the next one is a new arrival
  const said = await sees(await frame(BROWN));
  expect(said, "the robot never remarked on the dog; " + trail).toMatch(/something for you|your dog/i);
}, 300_000);
