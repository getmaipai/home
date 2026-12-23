import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { sqlite } from "@/db";
import { remember, forgetByIds } from "@/lib/memory";
import type { PersonRow } from "@/types";

beforeEach(resetDb);

async function owner() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  return client;
}
async function addPerson(client: TestClient, displayName: string, role: string, secret?: string) {
  const response = await client.post("/api/people", { displayName, role, ...(secret ? { secret } : {}) });
  return await response.json() as { id: string };
}
async function login(personId: string, secret: string) {
  const client = new TestClient();
  await client.post("/api/auth/verify-secret", { personId, secret });
  return client;
}
function person(id: string) { return sqlite.query("SELECT * FROM people WHERE id = ?").get(id) as PersonRow; }
function addMemory(actorId: string) {
  const result = remember(person(actorId), { text: "Old fact about the garden", category: "preference", tier: "durable", scope: "person", person: actorId, importance: 0.6, source: "test" } as any);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
const edit = (c: TestClient, id: string, body: Record<string, unknown>) => c.post(`/api/memory/${id}/edit`, body);

describe("memory edit (MEM-04)", () => {
  test("an edit keeps the old text in a retired row and the new text is the one active record", async () => {
    const root = await owner();
    const adult = await addPerson(root, "Alex", "adult", "adultsecret");
    const saved = addMemory(adult.id);
    const res = await edit(await login(adult.id, "adultsecret"), saved.id, { text: "  The garden has lavender now  ", expected_hlc: saved.hlc });
    expect(res.status).toBe(200);
    const created = await res.json() as { id: string; text: string };
    expect(created.text).toBe("The garden has lavender now");
    expect(sqlite.query("SELECT text, status, superseded_by FROM memory_records WHERE id = ?").get(saved.id)).toMatchObject({ text: "Old fact about the garden", status: "superseded", superseded_by: created.id });
    expect(sqlite.query("SELECT count(*) AS n FROM memory_records WHERE person = ? AND status = 'active'").get(adult.id)).toMatchObject({ n: 1 });
  });

  test("the new text is queued for embedding like a new memory", async () => {
    const root = await owner();
    const adult = await addPerson(root, "Alex", "adult", "adultsecret");
    const saved = addMemory(adult.id);
    const created = await (await edit(await login(adult.id, "adultsecret"), saved.id, { text: "The garden has lavender now" })).json() as { id: string };
    const row = sqlite.query("SELECT status, text FROM memory_records WHERE id = ?").get(created.id) as { status: string; text: string };
    expect(row).toMatchObject({ status: "active", text: "The garden has lavender now" });
    // embedding is fire-and-forget: let it settle, then the new row is either embedded or queued for retry
    await new Promise((r) => setTimeout(r, 200));
    const onPath = (sqlite.query("SELECT count(*) AS n FROM memory_embeddings WHERE memory_id = ?").get(created.id) as { n: number }).n
      + (sqlite.query("SELECT count(*) AS n FROM pending_embeddings WHERE memory_id = ?").get(created.id) as { n: number }).n;
    expect(onPath).toBe(1);
  });

  test("another person's memory is refused", async () => {
    const root = await owner();
    const adult = await addPerson(root, "Alex", "adult", "adultsecret");
    const other = await addPerson(root, "Blair", "adult", "othersecret");
    const saved = addMemory(adult.id);
    expect((await edit(await login(other.id, "othersecret"), saved.id, { text: "Nope" })).status).toBe(403);
    expect((await edit(root, "mem-does-not-exist", { text: "Nope" })).status).toBe(404);
  });

  test("blank text is refused with a plain message", async () => {
    const root = await owner();
    const adult = await addPerson(root, "Alex", "adult", "adultsecret");
    const saved = addMemory(adult.id);
    const res = await edit(await login(adult.id, "adultsecret"), saved.id, { text: "   " });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("Enter the memory text you want to keep.");
    expect(sqlite.query("SELECT status FROM memory_records WHERE id = ?").get(saved.id)).toMatchObject({ status: "active" });
  });

  test("a stale save returns 409 with a plain message and changes nothing", async () => {
    const root = await owner();
    const adult = await addPerson(root, "Alex", "adult", "adultsecret");
    const saved = addMemory(adult.id);
    const me = await login(adult.id, "adultsecret");
    expect((await edit(me, saved.id, { text: "First change", expected_hlc: saved.hlc })).status).toBe(200);
    const res = await edit(me, saved.id, { text: "Second change", expected_hlc: saved.hlc });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain("changed since you opened it");
    expect(sqlite.query("SELECT count(*) AS n FROM memory_records WHERE text = 'Second change'").get()).toMatchObject({ n: 0 });
  });

  test("a forgotten memory cannot be edited and stays forgotten", async () => {
    const root = await owner();
    const adult = await addPerson(root, "Alex", "adult", "adultsecret");
    const saved = addMemory(adult.id);
    const outcomes = forgetByIds(person(adult.id), [saved.id]);
    expect(outcomes[0]?.deleted).toBe(true);
    const res = await edit(await login(adult.id, "adultsecret"), saved.id, { text: "Back again" });
    expect([400, 403, 404]).toContain(res.status);
    const row = sqlite.query("SELECT text, status, deleted_at FROM memory_records WHERE id = ?").get(saved.id) as { text: string; status: string; deleted_at: string | null };
    expect(row.text).toBe("[forgotten]");
    expect(row.deleted_at).not.toBeNull();
  });
});
