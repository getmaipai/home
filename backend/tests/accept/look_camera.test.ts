// PERCEPT-43 and PERCEPT-44: an adult asks about a camera an admin added, the hub takes one picture through Home Assistant and the model gets
// a description of it (43); asked to turn the camera, the hub sends one step to Home Assistant first (44). A child is refused and no camera is
// touched, a camera nobody added is never reached. The hub is a real process; Home Assistant is a stand-in HTTP server (picture and PTZ service),
// and the Stack's vision and the chat model are stand-ins.
import { afterAll, beforeAll, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

const SEEN = "A hallway with a red coat on a hook.";
const PORCH = "camera.porch";
let home: HomeProcess;
let stack: FakeStack;
let ha: ReturnType<typeof Bun.serve>;
let owner: Session;
let child: Session;
const haCalls: string[] = [];

beforeAll(async () => {
  const jpeg = new Uint8Array(await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 160, g: 30, b: 30 } } }).jpeg().toBuffer());
  ha = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      haCalls.push(`${req.method} ${url.pathname} ${req.headers.get("authorization") ?? ""}${req.method === "POST" ? " " + (await req.text()) : ""}`);
      if (req.method === "GET" && url.pathname === `/api/camera_proxy/${PORCH}`) return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
      if (req.method === "POST" && url.pathname === "/api/services/onvif/ptz") return Response.json([]);
      return new Response("not found", { status: 404 });
    },
  });
  stack = new FakeStack(
    (request) => {
      const whole = JSON.stringify(request?.messages ?? "");
      if (/data:image/.test(whole)) return SEEN;                                              // the vision model describes the picture
      const tool = [...(request?.messages ?? [])].reverse().find((m: any) => m.role === "tool");
      return tool ? String(typeof tool.content === "string" ? tool.content : JSON.stringify(tool.content)).slice(0, 400) : "Okay.";
    },
    () => undefined,
    (request) => {
      const names = (request?.tools ?? []).map((t: any) => t.function?.name);
      if (!names.includes("look_camera") || (request?.messages ?? []).some((m: any) => m.role === "tool")) return undefined;
      const user = String([...(request?.messages ?? [])].reverse().find((m: any) => m.role === "user")?.content ?? "");
      const move = /turn the camera left/i.test(user) ? "left" : "";
      return /camera/i.test(user) ? [{ id: "call-1", type: "function", function: { name: "look_camera", arguments: JSON.stringify({ camera: PORCH, move }) } }] : undefined;
    },
  );
  stack.vision = true;
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const made = await owner.post("/api/people", { displayName: "Rivet", role: "child" });
  expect(made.status, await made.clone().text()).toBe(201);
  child = home.session();
  expect((await child.post("/api/auth/select", { personId: ((await made.json()) as { id: string }).id })).status).toBe(200);
  for (const [key, value] of [["engines.stack.url", stack.url], ["home.base_url", `http://localhost:${ha.port}`], ["home.access_token", "test-token"], ["perception.cameras", PORCH]] as const) {
    const set = await owner.put("/api/settings", { scope: "household", key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
}, 240_000);

afterAll(async () => { ha?.stop(true); await stack?.stop(); await home?.destroy(); });

async function turn(who: Session, text: string): Promise<string> {
  const res = await who.post("/api/turn", { surface: "chat", text });
  expect(res.status, await res.clone().text()).toBe(200);
  return await res.text();
}

test("PERCEPT-43: an adult asks about the porch camera and the model gets a description of one picture from it", async () => {
  const from = haCalls.length;
  const before = stack.requests().length;
  const body = await turn(owner, "What does the porch camera show?");
  const calls = haCalls.slice(from);
  expect(calls.some((c) => c.startsWith(`GET /api/camera_proxy/${PORCH} Bearer test-token`)), "the hub never took a picture: " + calls.join(" | ")).toBe(true);
  expect(calls.some((c) => c.includes("/api/services/onvif/ptz")), "a plain look turned the camera").toBe(false);
  const sent = JSON.stringify(stack.requests().slice(before));
  expect(sent, "the description of the picture never reached the model").toContain(SEEN);
  expect(body).toContain("coat");
}, 240_000);

test("PERCEPT-44: asked to turn the camera left, the hub sends one pan step before it looks", async () => {
  const from = haCalls.length;
  await turn(owner, "Turn the camera left and tell me what the porch camera shows");
  const calls = haCalls.slice(from);
  const ptz = calls.findIndex((c) => c.startsWith("POST /api/services/onvif/ptz"));
  const pic = calls.findIndex((c) => c.startsWith("GET /api/camera_proxy/"));
  expect(ptz, "no pan step reached Home Assistant: " + calls.join(" | ")).toBeGreaterThanOrEqual(0);
  expect(calls[ptz]).toMatch(/"pan":"LEFT"/);
  expect(calls[ptz]).toContain(PORCH);
  expect(pic, "no picture followed the move").toBeGreaterThan(ptz);
}, 240_000);

test("a child is refused and no camera is touched", async () => {
  const from = haCalls.length;
  const before = stack.requests().length;
  await turn(child, "What does the porch camera show?");
  expect(haCalls.slice(from), "a child's turn reached the camera").toEqual([]);
  expect(JSON.stringify(stack.requests().slice(before))).not.toContain(SEEN);
}, 240_000);

test("PERCEPT-33: a question sent with a picture reaches the model with the line to ask rather than assert, and a turn without one does not", async () => {
  const me = ((await (await owner.get("/api/people")).json()) as Array<{ id: string; role?: string }>).find((p) => p.role === "owner")!.id;
  expect((await owner.put("/api/settings", { scope: `person:${me}`, key: "chat.photo_uploads", value: true })).status).toBe(200);
  const line = "end with one question for the person that would settle it";
  const picture = new Uint8Array(await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 240, g: 240, b: 235 } } }).png().toBuffer());
  const ask = async (text: string): Promise<void> => {               // as the app sends it: the picture first, then the streamed turn
    const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
    const form = new FormData();
    form.append("file", new File([picture], "picture.png", { type: "image/png" }));
    form.append("turn_id", turnId);
    const uploaded = await fetch(new URL("/api/attachments/upload", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form });
    expect(uploaded.status, await uploaded.clone().text()).toBe(201);
    const stored = (await uploaded.json()) as { conversation_id: string; image: unknown };
    const res = await owner.post("/api/turn/stream", { surface: "chat", text, conversation_id: stored.conversation_id, turn_id: turnId, images: [stored.image] });
    expect(res.status, await res.clone().text()).toBe(200);
    await res.text();
  };
  const before = stack.requests().length;
  await ask("Is that salt?");
  const withPicture = stack.requests().slice(before).map((r: any) => String((r.messages ?? []).at(-1)?.content ?? "")).filter((m) => m.includes("Is that salt?"));
  expect(withPicture.some((m) => m.includes(line)), "the question with a picture travelled without the line").toBe(true);
  const from = stack.requests().length;
  await turn(owner, "Do you like the smell of rain?");
  const without = stack.requests().slice(from).map((r: any) => String((r.messages ?? []).at(-1)?.content ?? "")).filter((m) => m.includes("smell of rain"));
  expect(without.length, "the plain question never reached the model").toBeGreaterThan(0);
  expect(without.some((m) => m.includes(line)), "a turn with no picture carried the picture line").toBe(false);
}, 240_000);
