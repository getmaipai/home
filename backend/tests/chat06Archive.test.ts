import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function setup() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const made = resolveOrCreateConversation(actor, "chat");
  if (!made.ok) throw new Error("no conversation");
  return { owner, id: made.value.id };
}

async function ids(client: TestClient, query: string): Promise<string[]> {
  const rows = (await (await client.get(`/api/conversations${query}`)).json()) as { id: string }[];
  return rows.map((row) => row.id);
}

describe("CHAT-06 archive and restore", () => {
  test("an archived chat leaves the main list, shows in the archived list, and comes back on restore", async () => {
    const { owner, id } = await setup();
    expect(await ids(owner, "")).toContain(id);
    expect((await owner.request(`/api/conversations/${id}`, { method: "PATCH", body: { archived: true } })).status).toBe(200);
    expect(await ids(owner, "")).not.toContain(id);
    expect(await ids(owner, "?archived=only")).toContain(id);
    expect((await owner.request(`/api/conversations/${id}`, { method: "PATCH", body: { archived: false } })).status).toBe(200);
    expect(await ids(owner, "")).toContain(id);
    expect(await ids(owner, "?archived=only")).not.toContain(id);
  });

  test("an archived chat is still found by search when archived chats are included", async () => {
    const { owner, id } = await setup();
    await owner.request(`/api/conversations/${id}`, { method: "PATCH", body: { title: "Tomato plan", archived: true } });
    expect(await ids(owner, "?q=Tomato&archived=include")).toContain(id);
  });

  test("a person cannot archive or restore another person's chat", async () => {
    const { owner, id } = await setup();
    const made = await owner.post("/api/people", { displayName: "Nova", role: "adult", secret: "correcthorse2" });
    const nova = (await made.json()) as { id: string };
    const other = new TestClient();
    expect((await other.post("/api/auth/verify-secret", { personId: nova.id, secret: "correcthorse2" })).status).toBe(200);
    const refused = await other.request(`/api/conversations/${id}`, { method: "PATCH", body: { archived: true } });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(await ids(owner, "")).toContain(id);
    expect((await other.request(`/api/conversations/${id}`, { method: "DELETE" })).status).toBeGreaterThanOrEqual(400);
    expect(await ids(owner, "")).toContain(id);
  });
});
