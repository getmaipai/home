// PERCEPT-17: every picture source enters the hub through one intake. The same three requests (a camera look, a chat upload, a robot's frame)
// succeed on the hub, and on a copy of the hub whose intake refuses everything, all three are turned away: none has a way round it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";

const BACKEND = join(import.meta.dir, "..", "..");
const COPY = join(BACKEND, "..", ".accept-broken-intake");
const PORCH = "camera.porch";
let stack: FakeStack;
let ha: ReturnType<typeof Bun.serve>;
let jpeg: Uint8Array;

beforeAll(async () => {
  jpeg = new Uint8Array(await sharp({ create: { width: 320, height: 240, channels: 3, background: "#46a" } }).jpeg().toBuffer());
  ha = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => new URL(req.url).pathname === `/api/camera_proxy/${PORCH}` ? new Response(jpeg, { headers: { "content-type": "image/jpeg" } }) : new Response("{}", { headers: { "content-type": "application/json" } }) });
  stack = new FakeStack(() => "I looked.", undefined, (request) => {
    if (!(request?.tools ?? []).some((t: any) => t.function?.name === "look_camera") || (request?.messages ?? []).some((m: any) => m.role === "tool")) return undefined;
    return [{ id: "call-1", type: "function", function: { name: "look_camera", arguments: JSON.stringify({ camera: PORCH }) } }];
  });
  stack.vision = true;
  rmSync(COPY, { recursive: true, force: true });
  cpSync(BACKEND, COPY, { recursive: true, filter: (from) => !["node_modules", "data", ".runs"].map((name) => join(BACKEND, name)).includes(from) });
  symlinkSync(join(BACKEND, "node_modules"), join(COPY, "node_modules"));
  const intake = join(COPY, "src", "lib", "perception", "intake.ts");
  const source = readFileSync(intake, "utf8");
  const broken = source.replace(/(export function takeIn\([\s\S]*?\): Observation \{)/, '$1\n  throw new Error("this intake takes nothing");');
  expect(broken).not.toBe(source);
  writeFileSync(intake, broken);
});

afterAll(async () => { await stack?.stop(); ha?.stop(true); rmSync(COPY, { recursive: true, force: true }); });

/** Boot a hub from this source folder and try each of the three ways a picture gets in. */
async function tryAllThree(backend: string): Promise<{ camera: boolean; chat: number; robot: number }> {
  const home = await HomeProcess.boot({}, undefined, backend);
  try {
    const owner: Session = home.session();
    expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
    const ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string }>)[0]!.id;
    for (const [scope, key, value] of [["household", "engines.stack.url", stack.url], ["household", "home.base_url", `http://localhost:${ha.port}`], ["household", "home.access_token", "test-token"],
      ["household", "perception.cameras", PORCH], ["household", "home.robots.enabled", true], [`person:${ownerId}`, "chat.photo_uploads", true]] as const) {
      expect((await owner.put("/api/settings", { scope, key, value })).status, key).toBe(200);
    }
    const before = stack.requests().length;
    await (await owner.post("/api/turn", { surface: "chat", text: "What does the porch camera show?" })).text();
    const camera = stack.requests().slice(before).some((r: any) => JSON.stringify(r.messages).includes("image_url"));

    const form = new FormData();
    form.append("file", new File([jpeg], "porch.jpg", { type: "image/jpeg" }));
    form.append("turn_id", `turn-${Math.random().toString(36).slice(2, 12)}`);
    const chat = (await fetch(new URL("/api/attachments/upload", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form })).status;

    const { cookie } = await pairRobot(home, owner);
    const robot = (await fetch(new URL("/api/devices/me/vision?purpose=ask", home.base), { method: "POST", headers: { cookie, "content-type": "image/jpeg" }, body: jpeg })).status;
    return { camera, chat, robot };
  } finally {
    await home.destroy();
  }
}

test("PERCEPT-17: a camera look, a chat picture and a robot's frame all pass through the one intake", async () => {
  expect(await tryAllThree(BACKEND)).toEqual({ camera: true, chat: 201, robot: 200 });
  const refused = await tryAllThree(COPY);
  expect(refused.camera, "a camera picture got round the intake").toBe(false);
  expect(refused.chat, "a chat picture got round the intake").not.toBe(201);
  expect(refused.robot, "a robot's picture got round the intake").not.toBe(200);
}, 600_000);
