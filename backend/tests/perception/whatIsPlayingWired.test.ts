// The song tool asks the house what is playing before it opens the microphone (PERCEPT-21 wired).
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import * as house from "@/lib/house/connection";
import { runSongNameTool } from "@/lib/songNameTool";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

const players = [{ entity_id: "media_player.tv", state: "playing", attributes: { media_title: "The Long Voyage", media_series_title: "Sea Tales", friendly_name: "Living room TV" } }];
let spy: ReturnType<typeof spyOn> | null = null;
beforeEach(() => {
  resetDb();
  spy = spyOn(house, "houseLanFetch").mockReturnValue({ ok: true, token: "t", lanFetch: async () => ({ ok: true, status: 200, truncated: false, text: JSON.stringify(players) }) } as never);
});
afterEach(() => { spy?.mockRestore(); });

async function robotFor(role: "adult" | "child"): Promise<string> {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  let person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  if (role === "child") {
    expect((await client.post("/api/people", { displayName: "Pippa", role: "child", secret: "childpin1" })).status).toBe(201);
    person = db.select().from(people).where(eq(people.displayName, "Pippa")).get()!;
  }
  db.insert(devices).values({ id: "device-robot-1", personId: person.id, name: "Robot", kind: "robot", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:test" } as never).run();
  return "device-robot-1";
}
const ask = async (deviceId: string) => (await runSongNameTool({ callId: "c", deviceId, surface: "robot", args: { question: "what is this" }, command: () => {} })).result.reply.text;

test("an adult's robot names what the house is already playing", async () => {
  expect(await ask(await robotFor("adult"))).toBe("That is The Long Voyage, from Sea Tales, on Living room TV.");
});

test("a child's robot is not read the title off the house's screens", async () => {
  expect(await ask(await robotFor("child"))).not.toContain("Voyage");
});
