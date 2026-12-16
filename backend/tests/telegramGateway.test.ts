// Parity row 22: a linked adult messages the bot and gets an answer; nobody else does, and switched off Telegram is never called.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetInboundPairingForTests, createInboundPairing } from "@/lib/inbound/pairing";
import { linkedCount, runInboundOnce, type InboundDeps } from "@/lib/inbound/service";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); __resetInboundPairingForTests(); });

async function sage() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}

function on() {
  setHouseholdSettingValue("notifications.telegram.bot_token", "111:test-token");
  setHouseholdSettingValue("notifications.telegram.inbound", true);
}

let update = 0;
function bot(text: string, options: { from?: number; group?: boolean } = {}) {
  const sent: string[] = [];
  const turns: { text: string; inbound: unknown }[] = [];
  const from = options.from ?? 42;
  const deps: InboundDeps = {
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: [{ update_id: ++update, message: { text, from: { id: from }, chat: { id: from, type: options.group ? "group" : "private" } } }] }) }),
    send: async (_chat, reply) => { sent.push(reply); return true; },
    runTurn: async (_actor, _surface, said, opts) => { turns.push({ text: said, inbound: opts.inbound }); return { ok: true, kind: "immediate", value: { reply: { text: "Hello from Home." } } } as never; },
  };
  return { deps, sent, turns };
}

test("off means Telegram is never called", async () => {
  let called = false;
  await runInboundOnce({ fetchFn: async () => { called = true; throw new Error("no"); } });
  expect(called).toBe(false);
});

test("a code links one adult, whose message is answered as an inbound turn", async () => {
  const { person } = await sage();
  on();
  const stranger = bot("what is in the fridge?");
  await runInboundOnce(stranger.deps);
  expect(stranger.turns).toEqual([]);
  const { code } = createInboundPairing({ personId: person.id, band: "adult", capabilities: [] });
  await runInboundOnce(bot(`/pair ${code}`).deps);
  expect(linkedCount(person.id)).toBe(1);
  const message = bot("hi there");
  await runInboundOnce(message.deps);
  expect(message.turns).toEqual([{ text: "hi there", inbound: true }]);
  expect(message.sent).toEqual(["Hello from Home."]);
  const group = bot("hi all", { group: true });
  await runInboundOnce(group.deps);
  expect(group.turns).toEqual([]);
});

test("a person who is no longer an adult gets nothing, and unlinking stops replies", async () => {
  const { client, person } = await sage();
  on();
  const { code } = createInboundPairing({ personId: person.id, band: "adult", capabilities: [] });
  await runInboundOnce(bot(`/pair ${code}`).deps);
  db.update(people).set({ role: "teen" }).where(eq(people.id, person.id)).run();
  const teen = bot("hi");
  await runInboundOnce(teen.deps);
  expect(teen.turns).toEqual([]);
  db.update(people).set({ role: "owner" }).where(eq(people.id, person.id)).run();
  expect((await client.delete("/api/telegram-link")).status).toBe(200);
  const after = bot("hi");
  await runInboundOnce(after.deps);
  expect(after.turns).toEqual([]);
});
