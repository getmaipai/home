// MODES-HOME-01: /api/ai/stack/modes forwards the Stack's per-feature mode records for the Settings page. Admins only; Home names who asked.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let calls: Array<{ method: string; path: string; body: unknown }> = [];
let refuse = false;
beforeEach(() => {
  resetDb(); calls = []; refuse = false;
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); const method = init?.method ?? "GET";
    calls.push({ method, path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (refuse) return Response.json({ error: "No Max switch is built for this feature yet." }, { status: 409 });
    if (url.pathname === "/stack/v1/modes") return Response.json({ modes: [{ feature: "chat", mode: "normal" }] });
    return Response.json({ feature: "chat", mode: method === "DELETE" ? "normal" : "max" });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); });

async function admin() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}

describe("modes forwarding", () => {
  test("an admin lists the Stack's records", async () => {
    const { client } = await admin();
    const res = await client.get("/api/ai/stack/modes");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ modes: [{ feature: "chat", mode: "normal" }] });
    expect(calls).toEqual([{ method: "GET", path: "/stack/v1/modes", body: undefined }]);
  });

  test("setting Max names the admin as the holder, whatever the page sent", async () => {
    const { client, actor } = await admin();
    const res = await client.put("/api/ai/stack/modes/chat", { level: "boost", held_by: "someone_else", pinned: true, grace_ms: 600000 });
    expect(res.status).toBe(200);
    // After a change Home reads the Stack's records again, so the cache follows; only the write is the page's own call.
    expect(calls.filter((call) => call.method !== "GET")).toEqual([{ method: "PUT", path: "/stack/v1/modes/chat", body: { level: "boost", held_by: actor.id, pinned: true, grace_ms: 600000 } }]);
  });

  test("release is forwarded, and the Stack's refusal sentence and status come back as they are", async () => {
    const { client } = await admin();
    expect((await client.delete("/api/ai/stack/modes/chat")).status).toBe(200);
    expect(calls[0]).toEqual({ method: "DELETE", path: "/stack/v1/modes/chat", body: undefined });
    refuse = true;
    const res = await client.put("/api/ai/stack/modes/picture", { mode: "max" });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe("No Max switch is built for this feature yet.");
  });

  test("signed out is 401 and a plain adult is 403; nothing reaches the Stack", async () => {
    const { client, actor } = await admin();
    expect((await new TestClient().get("/api/ai/stack/modes")).status).toBe(401);
    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    expect((await client.get("/api/ai/stack/modes")).status).toBe(403);
    expect((await client.put("/api/ai/stack/modes/chat", { mode: "max" })).status).toBe(403);
    expect((await client.delete("/api/ai/stack/modes/chat")).status).toBe(403);
    expect(calls).toEqual([]);
  });
});
