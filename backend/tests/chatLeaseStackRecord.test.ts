// MODES-HOME-02: the Max chat lease keeps deciding (people, queue, in flight), and tells the Stack's chat mode record who holds it and that it is in
// use, so the Stack's own idle timer ends a Max Home forgot (a Home restart, a crash). Best effort: an older Stack without the record changes nothing.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createGrant } from "@/lib/grants";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { setHouseholdSettingValue } from "@/lib/settings";
import { setSetupCodingChoice } from "@/lib/setupState";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { __resetChatLeaseForTests, startChatLease } from "@/lib/chatLeaseRuntime";
import { setChatTurnObserver, trackChatLease } from "@/lib/jobs/householdQueue";
import { createStackClient } from "@/lib/stack/client";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let mode: "normal" | "coding" = "normal";
let hasRecord = true;
let seen: Array<{ key: string; body: unknown }> = [];

const server = Bun.serve({
  port: 0, hostname: "127.0.0.1",
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const raw = req.method === "GET" ? "" : await req.text();
    seen.push({ key: `${req.method} ${path}`, body: raw ? JSON.parse(raw) : undefined });
    if (path.startsWith("/stack/v1/modes/")) return hasRecord ? Response.json({ feature: "chat", mode: "max" }) : Response.json({ error: "Not found" }, { status: 404 });
    if (path === "/stack/v1/roles") return Response.json({ roles: [{ id: "coding", label: "Coding", wire: "chat", residency: "swap", endpoints: [], quality: [], sharesModelWith: null, state: { state: "ready", since: "2026-10-22T00:00:00Z" }, reason: null, model: null, check: { state: "passed", at: null, reason: null, stale: false } }] });
    if (path === "/stack/v1/coding/mode" && req.method === "POST") { mode = (JSON.parse(raw) as { mode: "normal" | "coding" }).mode; return Response.json({ mode, state: "stable" }); }
    if (path === "/stack/v1/coding/mode") return Response.json({ mode, target: mode, state: "stable", reason: null, available: true, checks: { engine: true, pieces: true, hardware: true, memory: true, bench: true }, memory: { plan_bytes: 1, budget_bytes: 2 }, self_test: { passed_at: "2026-11-01T00:00:00.000Z", stale: false } });
    return Response.json({ error: "unscripted" }, { status: 404 });
  },
});
afterAll(() => { server.stop(true); __resetStackEngineForTests(); });

let clock = Date.now();
beforeEach(() => {
  resetDb(); mode = "normal"; hasRecord = true; seen = []; clock = Date.now();
  __setStackClientForTests(createStackClient({ baseUrl: `http://127.0.0.1:${server.port}` }));
  setHouseholdSettingValue("coding.enabled", true); setSetupCodingChoice("later"); __setMissingCodingPieceForTests(null);
  __resetChatLeaseForTests(() => clock);
});
afterEach(() => { setChatTurnObserver(null); });

async function holder() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  createGrant({ id: actor.id, role: "owner" }, { person: actor.id, action: "tier.max:chat", effect: "allow", acknowledged_at: new Date().toISOString(), acknowledged_by_person_id: actor.id } as never);
  db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
  return { client, actor };
}
const until = async (test: () => boolean) => { for (let i = 0; i < 100 && !test(); i += 1) await new Promise((r) => setTimeout(r, 20)); };

describe("the Stack's chat record follows the lease", () => {
  test("taking the lease tells the Stack who holds chat Max, once the big model is up", async () => {
    const { client, actor } = await holder();
    expect((await client.post("/api/ai/chat-lease", {})).status).toBe(200);
    const put = seen.find((s) => s.key === "PUT /stack/v1/modes/chat");
    expect(put?.body).toEqual({ mode: "max", held_by: actor.id });
    expect(seen.findIndex((s) => s.key === "POST /stack/v1/coding/mode")).toBeLessThan(seen.findIndex((s) => s.key === "PUT /stack/v1/modes/chat"));
  });

  test("a Stack with no modes record still lets the lease be taken and given back", async () => {
    hasRecord = false;
    const { client } = await holder();
    expect(await (await client.post("/api/ai/chat-lease", {})).json()).toMatchObject({ state: "held", held_by_you: true });
    expect(mode).toBe("coding");
    expect(await (await client.delete("/api/ai/chat-lease")).json()).toMatchObject({ state: "off" });
    expect(mode).toBe("normal");
  });

  test("a chat turn keeps the Stack's Max on while it runs and restarts the timer when it ends", async () => {
    const { client } = await holder();
    await client.post("/api/ai/chat-lease", {});
    startChatLease();
    seen = [];
    const turn = trackChatLease("someone", { release() {} });
    await until(() => seen.some((s) => s.key === "POST /stack/v1/modes/chat/touch"));
    expect(seen.find((s) => s.key === "POST /stack/v1/modes/chat/touch")?.body).toEqual({ in_flight: 1 });
    turn.release();
    await until(() => seen.filter((s) => s.key === "POST /stack/v1/modes/chat/touch").length === 2);
    expect(seen.filter((s) => s.key === "POST /stack/v1/modes/chat/touch")[1]?.body).toEqual({ in_flight: 0 });
  });

  test("no lease held means no touch is sent", async () => {
    startChatLease();
    const turn = trackChatLease("someone", { release() {} });
    turn.release();
    await new Promise((r) => setTimeout(r, 100));
    expect(seen.filter((s) => s.key.includes("/touch"))).toEqual([]);
  });
});
