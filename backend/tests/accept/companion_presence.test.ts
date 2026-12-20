// PERCEPT-31: what a companion notices in a picture comes from its own presence block. The same picture, sent to two shipped companions that
// declare different interests and to one that declares none, reaches the model with that companion's line or with no line.
import { afterAll, beforeAll, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;

beforeAll(async () => {
  stack = new FakeStack(() => "That is a nice picture.");
  stack.vision = true;
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string }>)[0]!.id;
  for (const [scope, key, value] of [["household", "engines.stack.url", stack.url], [`person:${ownerId}`, "chat.photo_uploads", true]] as const) {
    expect((await owner.put("/api/settings", { scope, key, value })).status, key).toBe(200);
  }
}, 240_000);

afterAll(async () => { await stack?.stop(); await home?.destroy(); });

/** Send one picture to a new chat with this companion and return what the model was sent. */
async function seenBy(companion: string): Promise<string> {
  const made = await owner.post("/api/conversations", { companion_id: companion });
  expect(made.status, await made.clone().text()).toBeLessThan(300);
  const { id } = (await made.json()) as { id: string };
  const picture = new Uint8Array(await sharp({ create: { width: 320, height: 240, channels: 3, background: "#3a7" } }).png().toBuffer());
  const form = new FormData();
  form.append("file", new File([picture], "garden.png", { type: "image/png" }));
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  form.append("turn_id", turnId);
  form.append("conversation_id", id);
  const uploaded = await fetch(new URL("/api/attachments/upload", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form });
  expect(uploaded.status, await uploaded.clone().text()).toBe(201);
  const before = stack.requests().length;
  const turn = await owner.post("/api/turn/stream", { surface: "chat", text: "Have a look at our garden", conversation_id: id, turn_id: turnId, images: [((await uploaded.json()) as { image: unknown }).image] });
  expect(turn.status, await turn.clone().text()).toBe(200);
  await turn.text();
  const sent = stack.requests().slice(before).map((r: any) => JSON.stringify(r.messages ?? r)).filter((m) => m.includes("Have a look at our garden")).join("\n");
  expect(sent, "the turn never reached the model").toContain("Have a look");
  return sent;
}

test("PERCEPT-31: each companion's own interests reach the model with a picture, and a companion with none adds no line", async () => {
  const tutor = await seenBy("tutor");
  const buddy = await seenBy("buddy");
  const plain = await seenBy("pal");
  expect(tutor).toContain("you notice: etymology");
  expect(buddy, "Buddy was told the Tutor's interests").not.toContain("etymology");
  expect(buddy).toMatch(/you notice: /);
  expect(plain).not.toContain("you notice:");
}, 300_000);
