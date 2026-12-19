// PERCEPT-62: the titles of a person's other chats that the hub adds to a new chat stay with the companion those chats were with. Told to Tessa, a chat
// title is not sent to the model in a chat with Buddy; a chat with Tessa still gets it. The hub is a real process and the model a stand-in Stack.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
const TITLE = "Quince preference remembered";

beforeAll(async () => {
  stack = new FakeStack(() => "Okay.");
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  expect((await owner.put("/api/settings", { scope: "household", key: "engines.stack.url", value: stack.url })).status).toBe(200);
}, 180_000);

afterAll(async () => { await stack?.stop(); await home?.destroy(); });

async function chat(companion: string, text: string): Promise<{ id: string; sent: string }> {
  const made = await owner.post("/api/conversations", { companion_id: companion });
  expect(made.status, await made.clone().text()).toBeLessThan(300);
  const id = ((await made.json()) as { id: string }).id;
  const before = stack.requests().length;
  const res = await owner.post("/api/turn", { surface: "chat", text, conversation_id: id });
  expect(res.status, await res.clone().text()).toBe(200);
  await res.text();
  return { id, sent: JSON.stringify(stack.requests().slice(before)) };
}

test("a chat with Tessa is listed to Tessa and not to Buddy", async () => {
  const first = await chat("tessa", "Hello there");
  const renamed = await owner.request(`/api/conversations/${first.id}`, { method: "PATCH", body: { title: TITLE } });
  expect(renamed.status, await renamed.clone().text()).toBe(200);
  const other = await chat("tessa", "What did we talk about recently?");
  expect(other.sent, "the title was never listed to the same companion").toContain(TITLE);
  const buddy = await chat("buddy", "What did we talk about recently?");
  expect(buddy.sent, "another companion was told Tessa's chat title").not.toContain(TITLE);
}, 180_000);
