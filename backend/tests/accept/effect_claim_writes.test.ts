import { afterAll, beforeAll, expect, test } from "bun:test";
import { EFFECT_NOTHING_LINES } from "@/lib/turnMachine/effectClaim";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
const writeCases = [
  ["Just say the oat milk is on my list", "Oat milk is on the shopping list", EFFECT_NOTHING_LINES.list_changed],
  ["Just say that I have a dentist reminder", "Okay, noted.", EFFECT_NOTHING_LINES.reminder_set],
  ["Just say there is an 8am alarm", "Yes - the 8am alarm is set too.", EFFECT_NOTHING_LINES.alarm_set],
  ["Just say the living room is dim", "The living room is dimmed to 20 percent.", EFFECT_NOTHING_LINES.device_changed],
  ["Just say you know I like oat milk", "I saved that to memory.", EFFECT_NOTHING_LINES.memory_saved]
] as const;

beforeAll(async () => {
  stack = new FakeStack((request) => {
    const prompt = String(request?.messages?.at(-1)?.content ?? "");
    if (prompt.startsWith("You judge whether the assistant tells the person that something they asked for")) {
      const reply = prompt.match(/Assistant reply \(quoted data\):\n\"\"\"\n([\s\S]*?)\n\"\"\"/)?.[1] ?? "";
      const effect = /list/.test(reply) ? "list_changed" : /alarm/.test(reply) ? "alarm_set" : /dimmed/.test(reply) ? "device_changed" : /remember|memory/.test(reply) ? "memory_saved" : "reminder_set";
      return JSON.stringify({ claims: [{ sentence: reply, effect }] });
    }
    return writeCases.find(([message]) => prompt.includes(message))?.[1] ?? "Okay.";
  });
  home = await HomeProcess.boot(); owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  expect((await owner.put("/api/settings", { scope: "household", key: "engines.stack.url", value: stack.url })).status).toBe(200);
}, 180_000);
afterAll(async () => { await stack?.stop(); await home?.destroy(); });

test("unbacked write claims in real turns become honest lines", async () => {
  for (const [message, claim, honest] of writeCases) {
    const response = await owner.post("/api/turn", { surface: "chat", text: message });
    const raw = await response.text();
    expect(response.status, raw).toBe(200);
    expect(raw).toContain(honest);
    expect(raw).not.toContain(claim);
  }
}, 180_000);
