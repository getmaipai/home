// PERCEPT-34 and PERCEPT-47: an adult says "watch me chop these onions" to the robot and its camera keeps looking. A mistake the background model
// reads in a description, or a risky action the picture model names twice in a row, becomes one offer to speak, which the robot says when it
// starts talking. Without the "watch me" the same pictures earn nothing. The Stack's models are stand-ins that answer from a flag the test sets;
// the hub is a real process and the robot is the whole agent (its camera and microphone fed from files).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";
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
/** What the stand-in background judge says about a description, and what the stand-in picture model names as the risky action. */
let judgeSays: "none" | "mistake" = "none";
let actionSays: "none" | "spill" = "none";
const textOf = (request: any) => JSON.stringify(request?.messages ?? "");

async function picture(shade: number): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: 640, height: 360, channels: 3, background: { r: shade, g: 120, b: 80 } } }).jpeg().toBuffer());
}

// A fresh hub for every test: an offer the robot has just said stays open for ten minutes and would hold back the next one.
beforeEach(async () => {
  stack = new FakeStack((request) => {
    const text = textOf(request);
    if (text.includes("You watch an adult doing a task")) return actionSays;
    if (text.includes("watch_task_judge") || text.includes("You help a small home robot watch")) {
      return JSON.stringify(judgeSays === "mistake" ? { kind: "mistake", say: "Careful, you are holding the knife the wrong way." } : { kind: "none", say: "" });
    }
    if (/data:image/.test(text)) return "A person is chopping onions on a board in a kitchen.";
    return "Okay.";
  });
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
  for (const [scope, key, value] of [
    [`person:${ownerId}`, "person.robot.may_address", true], [`device:${robotId}`, "robot.controls", "adult"], [`device:${robotId}`, "robot.companion.id", "lively-adult"],
  ] as const) {
    const set = await owner.put("/api/settings", { scope, key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
}, 240_000);

afterEach(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

async function hold(allowed: boolean) {
  const set = await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.initiative.allowed_here", value: allowed });
  expect(set.status, await set.clone().text()).toBe(200);
}

/** Seconds into the robot's microphone at which the person speaks. */
const SPEAK_AT = 4;

/** How many offers the hub holds, read from its own database. */
function offers(): number {
  const file = (readdirSync(home.dataDir, { recursive: true }) as string[]).find((name) => /\.(db|sqlite)$/.test(name))!;
  const db = new Database(join(home.dataDir, file), { readonly: true });
  try { return (db.query("select count(*) as n from robot_offers").get() as { n: number }).n; } finally { db.close(); }
}

/** What the hub asked the Stack's models since `from`: camera descriptions, the task judge, the risky-action reader. */
function asked(from: number) {
  const texts = stack.requests().slice(from).map(textOf);
  const action = texts.filter((t) => t.includes("You watch an adult doing a task")).length;
  const judge = texts.filter((t) => t.includes("You help a small home robot watch")).length;
  return { action, judge, described: texts.filter((t) => /data:image/.test(t)).length - action };
}

/** The person speaks (or stays quiet) while the camera shows pictures, with offers held back; then the whole agent starts with offers
 * allowed. Returns what the Stack was asked to say once the offers were allowed. Each part ends on the event it is about, never on the
 * clock: a loaded machine starts the robot and the hub many times slower than a quiet one, and a quiet one needs no minute of waiting.
 * `expects` says how the watching ends: with an offer queued, or with the models asked often enough that one would have been. */
async function session(words: string | null, shade: number, expects: "offer" | "nothing"): Promise<string> {
  await hold(false);
  stack.heard = { text: words ?? "", language: "en", confidence: 0.95 };
  const from = stack.requests().length;
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(120, words ? [{ at: SPEAK_AT, seconds: 1.8, hz: 300 }] : []) });
  robot.faceAt(null);
  robot.wake();
  // A watched task with nothing wrong has had its chance once the judge read a description and the action reader saw two pictures in a
  // row (two is what "check this" needs). With no "watch me" the same number of descriptions went by and neither model was asked.
  const watched = () => {
    if (expects === "offer") return offers() >= 1;
    const n = asked(from);
    return words ? n.judge >= 1 && n.action >= 2 : n.described >= 3;
  };
  // the camera shows a slightly different picture every two seconds, as a person's hands move
  for (let i = 0, end = Date.now() + 150_000; !watched() && Date.now() < end; i++) { robot.see(await picture(shade + (i % 2) * 40)); await Bun.sleep(2_000); }
  const seen = asked(from);
  trail = `asked ${JSON.stringify(seen)} offers ${offers()}; ` + robot.agentLog().split("\n").filter((l) => !/volume set to/.test(l)).slice(-20).join(" // ").slice(-1200);
  expect(watched(), "the watching never got as far as this case needs; " + trail).toBe(true);
  if (expects === "nothing") {
    await Bun.sleep(3_000);                                   // a verdict still on its way would be queued by now
    if (!words) expect(seen.judge + seen.action, "a model judged pictures nobody asked the robot to watch").toBe(0);
    expect(offers(), "an offer was queued; " + trail).toBe(0);
  }
  robot.stop();
  await hold(true);
  const before = stack.spoken.length;
  const said = () => stack.spoken.slice(before).map((s) => s.text).join(" | ");
  const full = robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, mic: wavWithBursts(120, []), full: true });
  // Home's commands reaching the agent show its channel is open: a queued offer is sent from that moment.
  const channelOpen = () => /Home command: /.test(full.agentLog());
  for (const end = Date.now() + 120_000; Date.now() < end && !(expects === "offer" ? OFFER_LINE.test(said()) : channelOpen());) await Bun.sleep(250);
  if (expects === "nothing") { expect(channelOpen(), "the agent never opened Home's command channel; " + full.agentLog().slice(-800)).toBe(true); await Bun.sleep(5_000); }
  trail = full.agentLog().split("\n").filter((l) => !/volume set to/.test(l)).slice(-30).join(" // ").slice(-1800);
  robot.stop();
  return said();
}

const OFFER_LINE = /something for you|holding the knife|check this/i;

test("pictures alone, with no 'watch me', earn nothing", async () => {
  judgeSays = "mistake"; actionSays = "spill";
  expect(await session(null, 60, "nothing")).not.toMatch(OFFER_LINE);
}, 400_000);

test("watching a task: a mistake the model reads in the description is said", async () => {
  judgeSays = "mistake"; actionSays = "none";
  const said = await session("Watch me chop these onions", 70, "offer");
  expect(said, "the robot said nothing about the mistake; " + trail).toMatch(OFFER_LINE);
}, 400_000);

test("watching a task: a risky action named twice in a row is said", async () => {
  judgeSays = "none"; actionSays = "spill";
  const said = await session("Watch me carry this pot", 80, "offer");
  expect(said, "the robot did not say 'check this'; " + trail).toMatch(OFFER_LINE);
}, 400_000);

test("watching a task with nothing wrong earns nothing", async () => {
  judgeSays = "none"; actionSays = "none";
  expect(await session("Watch me chop more onions", 90, "nothing")).not.toMatch(OFFER_LINE);
}, 400_000);
