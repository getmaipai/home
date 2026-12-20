// PERCEPT-38 and PERCEPT-16: a listed care camera sees someone upright and then lying still. After a minute the hub would ask "Are you okay?"; with
// no clear answer two minutes later the adult an admin named is told once, and a child is told nothing. Someone lying but moving, or who was never
// seen upright, is not told about. The hub is a real process; Home Assistant's camera is a stand-in HTTP server, and the Stack's body-keypoints route
// (16) is a stand-in whose answer the test sets.
import { afterEach, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

const CAMERA = "camera.living_room";
const TELL = "Someone has been lying still. Please check on them.";
let home: HomeProcess | undefined;
let stack: FakeStack | undefined;
let ha: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { ha?.stop(true); await stack?.stop(); await home?.destroy(); home = undefined; stack = undefined; ha = undefined; });

/** What the stand-in keypoint model says about the one person in the picture, and whether they are moving. */
let posture: "upright" | "lying" = "upright";
let moving = false;
let looks = 0;

async function setup(): Promise<{ marlow: Session; rivet: Session }> {
  const jpeg = new Uint8Array(await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 90, g: 90, b: 90 } } }).jpeg().toBuffer());
  ha = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => new URL(req.url).pathname === `/api/camera_proxy/${CAMERA}` ? new Response(jpeg, { headers: { "content-type": "image/jpeg" } }) : new Response("no", { status: 404 }) });
  stack = new FakeStack(() => "Okay.", async (path, req) => {
    if (!path.endsWith("/images/body/keypoints")) return undefined;
    await req.arrayBuffer();
    looks += 1;
    const shift = moving ? (looks % 2 === 0 ? 0.2 : -0.2) : 0;
    const joint = (x: number, y: number) => ({ x: x + shift, y: y + shift, confidence: 0.9 });
    return Response.json({ people: [{ posture, keypoints: { nose: joint(0.5, 0.2), left_shoulder: joint(0.4, 0.3), right_shoulder: joint(0.6, 0.3), left_hip: joint(0.45, 0.6), right_hip: joint(0.55, 0.6) } }] });
  });
  home = await HomeProcess.boot();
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
  return { marlow: sessions["Marlow"]!, rivet: sessions["Rivet"]! };
}

const told = async (who: Session): Promise<number> => ((await (await who.get("/api/notifications")).json()) as unknown[]).filter((n) => JSON.stringify(n).includes(TELL)).length;

test("upright, then lying still: the named adult is told once after the wait, a child is told nothing", async () => {
  posture = "upright"; moving = false; looks = 0;
  const { marlow, rivet } = await setup();
  const seen = Date.now() + 90_000;
  while (looks < 2 && Date.now() < seen) await Bun.sleep(1000);
  expect(looks, "the hub never looked through the camera").toBeGreaterThanOrEqual(2);
  posture = "lying";
  const end = Date.now() + 5 * 60_000;
  while ((await told(marlow)) === 0 && Date.now() < end) await Bun.sleep(3000);
  expect(await told(marlow), "the carer was never told").toBe(1);
  await Bun.sleep(30_000);
  expect(await told(marlow)).toBe(1);
  expect((await (await rivet.get("/api/notifications")).json()) as unknown[]).toEqual([]);
}, 900_000);

test("lying but moving, or lying from the start, tells nobody", async () => {
  posture = "lying"; moving = true; looks = 0;
  const { marlow } = await setup();
  await Bun.sleep(4 * 60_000);
  expect(looks, "the hub never looked").toBeGreaterThan(5);
  expect(await told(marlow)).toBe(0);
}, 600_000);

test("PERCEPT-04: someone who gets back up before the wait ends is not told about, and a later fall still is", async () => {
  posture = "upright"; moving = false; looks = 0;
  const { marlow } = await setup();
  const looked = async (n: number): Promise<void> => {
    const from = looks, end = Date.now() + 90_000;
    while (looks < from + n && Date.now() < end) await Bun.sleep(1000);
    expect(looks, "the hub stopped looking through the camera").toBeGreaterThanOrEqual(from + n);
  };
  await looked(2);
  posture = "lying";
  await Bun.sleep(100_000);                          // past the minute of stillness, inside the two minutes for an answer
  posture = "upright";
  await looked(2);
  await Bun.sleep(150_000);                          // well past when the carer would have been told
  expect(await told(marlow), "the carer was told about somebody who had got back up").toBe(0);
  posture = "lying";                                 // the same watch is still live: a second fall is told once
  const end = Date.now() + 5 * 60_000;
  while ((await told(marlow)) === 0 && Date.now() < end) await Bun.sleep(3000);
  expect(await told(marlow), "the second fall was never told").toBe(1);
}, 900_000);
