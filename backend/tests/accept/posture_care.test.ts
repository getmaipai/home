// PERCEPT-38 and PERCEPT-16: a listed care camera sees someone upright and then lying still. After a minute the hub would ask "Are you okay?"; with
// no clear answer two minutes later the adult an admin named is told once, and a child is told nothing. Someone lying but moving, or who was never
// seen upright, is not told about. The hub is a real process; Home Assistant's camera is a stand-in HTTP server, and the Stack's body-keypoints route
// (16) is a stand-in whose answer the test sets.
import { expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

// The product timings are read from the environment at use time, so this file shortens them and still waits on the real product clocks.
const LOOK_MS = 150;
const STILL_MS = 600;
const ANSWER_WAIT_MS = 900;

const CAMERA = "camera.living_room";
const TELL = "Someone has been lying still. Please check on them.";

/** One watch under test: its own hub, its own stand-ins, and the way to put it away. */
interface Rig {
  marlow: Session;
  rivet: Session;
  /** How many times the hub has looked through the camera so far. */
  looks(): number;
  /** What the stand-in keypoint model reports now. */
  say(posture: "upright" | "lying", moving: boolean): void;
  /** Waits until the hub has looked `n` more times, then hands back the count it saw. */
  waitLooks(n: number): Promise<number>;
  stop(): Promise<void>;
}

async function setup(): Promise<Rig> {
  const jpeg = new Uint8Array(await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 90, g: 90, b: 90 } } }).jpeg().toBuffer());
  // What the stand-in keypoint model says about the one person in the picture, and whether they are moving.
  let posture: "upright" | "lying" = "upright";
  let moving = false;
  let looks = 0;
  const ha = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => new URL(req.url).pathname === `/api/camera_proxy/${CAMERA}` ? new Response(jpeg, { headers: { "content-type": "image/jpeg" } }) : new Response("no", { status: 404 }) });
  const stack = new FakeStack(() => "Okay.", async (path, req) => {
    if (!path.endsWith("/images/body/keypoints")) return undefined;
    await req.arrayBuffer();
    looks += 1;
    const shift = moving ? (looks % 2 === 0 ? 0.2 : -0.2) : 0;
    const joint = (x: number, y: number) => ({ x: x + shift, y: y + shift, confidence: 0.9 });
    return Response.json({ people: [{ posture, keypoints: { nose: joint(0.5, 0.2), left_shoulder: joint(0.4, 0.3), right_shoulder: joint(0.6, 0.3), left_hip: joint(0.45, 0.6), right_hip: joint(0.55, 0.6) } }] });
  });
  const home = await HomeProcess.boot({
    MAIPAI_POSTURE_LOOK_MS: String(LOOK_MS),
    MAIPAI_POSTURE_STILL_MS: String(STILL_MS),
    MAIPAI_POSTURE_ANSWER_WAIT_MS: String(ANSWER_WAIT_MS),
  });
  const owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ids: Record<string, string> = {};
  const sessions: Record<string, Session> = {};
  for (const [name, role] of [["Marlow", "adult"], ["Rivet", "child"]] as const) {
    const secret = role === "child" ? undefined : "correcthorse";
    const res = await owner.post("/api/people", { displayName: name, role, ...(secret ? { secret } : {}) });
    expect(res.status, await res.clone().text()).toBe(201);
    ids[name] = ((await res.json()) as { id: string }).id;
    sessions[name] = home.session();
    const signIn = secret ? await sessions[name]!.post("/api/auth/verify-secret", { personId: ids[name], secret }) : await sessions[name]!.post("/api/auth/select", { personId: ids[name] });
    expect(signIn.status, await signIn.clone().text()).toBe(200);
  }
  for (const [key, value] of [["engines.stack.url", stack.url], ["home.base_url", `http://localhost:${ha.port}`], ["home.access_token", "test-token"], ["perception.cameras", CAMERA], ["care.posture_cameras", CAMERA], ["care.recipients", ids["Marlow"]!], ["care.enabled", true]] as const) {
    const set = await owner.put("/api/settings", { scope: "household", key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
  return {
    marlow: sessions["Marlow"]!,
    rivet: sessions["Rivet"]!,
    looks: () => looks,
    say(next: "upright" | "lying", nextMoving: boolean) { posture = next; moving = nextMoving; },
    async waitLooks(n: number): Promise<number> {
      const end = Date.now() + 30_000;
      while (looks < n && Date.now() < end) await Bun.sleep(50);
      return looks;
    },
    async stop() { ha.stop(true); await stack.stop(); await home.destroy(); },
  };
}

const notificationsOf = async (who: Session): Promise<unknown[]> => (await (await who.get("/api/notifications")).json()) as unknown[];
const told = async (who: Session): Promise<number> => (await notificationsOf(who)).filter((n) => JSON.stringify(n).includes(TELL)).length;
/** Polls until the carer has been told, with a deadline instead of a fixed sleep. */
const waitTold = async (who: Session): Promise<number> => {
  const end = Date.now() + 30_000;
  let count = await told(who);
  while (count === 0 && Date.now() < end) { await Bun.sleep(100); count = await told(who); }
  return count;
};

test.concurrent("upright, then lying still: the named adult is told once after the wait, a child is told nothing", async () => {
  const rig = await setup();
  try {
    rig.say("upright", false);
    expect(await rig.waitLooks(2), "the hub never looked through the camera").toBeGreaterThanOrEqual(2);
    rig.say("lying", false);
    expect(await waitTold(rig.marlow), "the carer was never told").toBe(1);
    await Bun.sleep(2 * LOOK_MS + ANSWER_WAIT_MS);
    expect(await told(rig.marlow)).toBe(1);
    expect(await notificationsOf(rig.rivet)).toEqual([]);
  } finally { await rig.stop(); }
}, 60_000);

test.concurrent("lying but moving, or lying from the start, tells nobody", async () => {
  const rig = await setup();
  try {
    rig.say("lying", true);
    await Bun.sleep(8 * LOOK_MS + STILL_MS);
    expect(rig.looks(), "the hub never looked").toBeGreaterThan(5);
    expect(await told(rig.marlow)).toBe(0);
  } finally { await rig.stop(); }
}, 60_000);

test.concurrent("PERCEPT-04: someone who gets back up before the wait ends is not told about, and a later fall still is", async () => {
  const rig = await setup();
  try {
    rig.say("upright", false);
    expect(await rig.waitLooks(2), "the hub stopped looking through the camera").toBeGreaterThanOrEqual(2);
    rig.say("lying", false);
    await Bun.sleep(STILL_MS + LOOK_MS);              // past the stretch of stillness, inside the wait for an answer
    rig.say("upright", false);
    const backUp = rig.looks();
    expect(await rig.waitLooks(backUp + 2), "the hub stopped looking through the camera").toBeGreaterThanOrEqual(backUp + 2);
    await Bun.sleep(ANSWER_WAIT_MS + STILL_MS);       // well past when the carer would have been told
    expect(await told(rig.marlow), "the carer was told about somebody who had got back up").toBe(0);
    rig.say("lying", false);                          // the same watch is still live: a second fall is told once
    expect(await waitTold(rig.marlow), "the second fall was never told").toBe(1);
  } finally { await rig.stop(); }
}, 60_000);