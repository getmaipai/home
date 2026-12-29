// PERCEPT-49: a face nobody has named is known again after both processes restart, kept only while remembering is on. The hub is a real
// process with the real face models; the robot is the real voice client. The face is a public-domain NASA portrait; no real family.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { DETECTOR_FILE, EMBEDDER_FILE, FACE_MODELS } from "./faceClient";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let deviceToken = "";
let robot: RobotProcess | undefined;

beforeAll(async () => {
  stack = new FakeStack(() => "I can see someone.");
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  deviceToken = (await pairRobot(home, owner)).deviceToken;
  const devices = (await (await owner.get("/api/devices")).json()) as { devices?: Array<{ id: string; kind: string }> } | Array<{ id: string; kind: string }>;
  const robotId = (Array.isArray(devices) ? devices : devices.devices!).find((d) => d.kind === "robot")!.id;
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.perception.seen_before", value: true })).status).toBe(200);
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.answer_when_addressed", value: false })).status).toBe(200); // these tests speak without saying its name
  const dir = join(home.dataDir, "models", "robot-assets");
  mkdirSync(dir, { recursive: true });
  for (const file of [DETECTOR_FILE, EMBEDDER_FILE]) copyFileSync(join(FACE_MODELS, file), join(dir, file));
}, 300_000);

afterAll(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

const stranger = async (brightness: number) => new Uint8Array(await sharp(`${FACE_MODELS}/stranger.jpg`).modulate({ brightness }).jpeg({ quality: 85 }).toBuffer());

async function lookAndAsk(picture: Uint8Array): Promise<string> {
  const before = stack.requests().length;
  stack.heard = { text: "Who is that in front of you", language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(40, [{ at: 12, seconds: 1.8, hz: 300 }]) });
  robot.see(picture);
  robot.faceAt(0);
  robot.wake();
  await Bun.sleep(30_000);
  const asked = () => stack.requests().slice(before).map((r: any) => JSON.stringify(r.messages ?? r)).filter((m) => m.includes("Who is that") && !m.includes("You name conversations")).at(-1) ?? ""; // the chat title request quotes the question too, and arrives later
  // A loaded machine can take longer than 30 s to get the question to the model: keep waiting for it, up to 180 s in all.
  for (const until = Date.now() + 150_000; !asked() && Date.now() < until;) await Bun.sleep(500);
  const text = asked();
  robot.stop();
  expect(text, "the question never reached the model").toContain("Who is that");
  return text;
}

test("a face nobody named is seen before after a restart, and never given a name", async () => {
  expect(await lookAndAsk(await stranger(1))).not.toMatch(/Recognized from enrolled faces: Sage/);
  await home.restart();
  const again = await lookAndAsk(await stranger(1.15));
  expect(again, "the face was not known again after the restart").toMatch(/1 of them seen before; who they are is not known/);
}, 900_000);
