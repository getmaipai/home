import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { sqlite } from "@/db";
import { remember } from "@/lib/memory";
import { CREDENTIAL_SAFE_MESSAGE } from "@/lib/memoryContentPolicy";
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
async function login(personId: string, secret?: string) {
  const client = new TestClient();
  if (secret) await client.post("/api/auth/verify-secret", { personId, secret });
  else await client.post("/api/auth/select", { personId });
  return client;
}
function person(id: string) { return sqlite.query("SELECT * FROM people WHERE id = ?").get(id) as PersonRow; }
function addMemory(actorId: string, overrides: Record<string, unknown> = {}) {
  const result = remember(person(actorId), { text: "Old fact about the garden", category: "preference", tier: "durable", scope: "person", person: actorId, importance: 0.6, source: "test", ...overrides } as any);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("POST /api/memory/:id/edit", () => {
  test("an adult edit supersedes the old row and records API provenance", async () => {
    const ownerClient = await owner();
    const adult = await addPerson(ownerClient, "Alex", "adult", "adultsecret");
    const saved = addMemory(adult.id);
    const response = await (await login(adult.id, "adultsecret")).post(`/api/memory/${saved.id}/edit`, { text: "The garden has lavender now" });
    expect(response.status).toBe(200);
    const replacement = await response.json() as { id: string; text: string; source: string };
    expect(replacement).toMatchObject({ text: "The garden has lavender now", source: `api:${adult.id}` });
    expect(sqlite.query("SELECT status, superseded_by FROM memory_records WHERE id = ?").get(saved.id)).toMatchObject({ status: "superseded", superseded_by: replacement.id });
    expect(sqlite.query("SELECT status FROM memory_records WHERE id = ?").get(replacement.id)).toMatchObject({ status: "active" });
  });

  test("another adult cannot edit a person's memory; admins can edit child but not teen memories", async () => {
    const root = await owner();
    const adult = await addPerson(root, "Alex", "adult", "adultsecret");
    const other = await addPerson(root, "Blair", "adult", "othersecret");
    const kid = await addPerson(root, "Kit", "child");
    const teen = await addPerson(root, "Tess", "teen");
    const admin = await addPerson(root, "Admin", "admin", "adminsecret");
    const denied = addMemory(adult.id);
    expect((await (await login(other.id, "othersecret")).post(`/api/memory/${denied.id}/edit`, { text: "No" })).status).toBe(403);
    const childRecord = addMemory(kid.id);
    expect((await root.post(`/api/memory/${childRecord.id}/edit`, { text: "Edited child memory" })).status).toBe(200);
    const teenRecord = addMemory(teen.id);
    expect((await (await login(admin.id, "adminsecret")).post(`/api/memory/${teenRecord.id}/edit`, { text: "Edited teen memory" })).status).toBe(403);
  });

  test("credential text and invalid lengths are rejected; unsigned caller gets 401", async () => {
    const root = await owner();
    const ownerId = (sqlite.query("SELECT id FROM people WHERE role = 'owner'").get() as { id: string }).id;
    const record = addMemory(ownerId);
    const id = record.id;
    const credential = await root.post(`/api/memory/${id}/edit`, { text: "My password is hunter2" });
    expect(credential.status).toBe(400);
    expect((await credential.json() as { error: string }).error).toBe(CREDENTIAL_SAFE_MESSAGE);
    expect((await root.post(`/api/memory/${id}/edit`, { text: "" })).status).toBe(400);
    expect((await root.post(`/api/memory/${id}/edit`, { text: "x".repeat(501) })).status).toBe(400);
    expect((await new TestClient().post(`/api/memory/${id}/edit`, { text: "Edited" })).status).toBe(401);
  });

  test("children cannot edit pinned records beyond supersede's privileged route rule", async () => {
    const root = await owner();
    const kid = await addPerson(root, "Kit", "child");
    const pinned = addMemory(kid.id, { pinned: true });
    expect((await (await login(kid.id)).post(`/api/memory/${pinned.id}/edit`, { text: "Changed" })).status).toBe(403);
  });
});

describe("POST /api/memory/:id/edit, same text (memory-r2 D1, D8)", () => {
  test("saving unchanged text keeps the memory active", async () => {
    const root = await owner();
    const saved = addMemory(person((sqlite.query("SELECT id FROM people LIMIT 1").get() as { id: string }).id).id, { text: "Sage keeps bees in the back garden" });
    const response = await root.post(`/api/memory/${saved.id}/edit`, { text: "Sage keeps bees in the back garden" });
    expect(response.status).toBe(200);
    expect(sqlite.query("SELECT status, superseded_by FROM memory_records WHERE id = ?").get(saved.id)).toMatchObject({ status: "active", superseded_by: null });
  });

  test("a capitals-only fix updates the row in place", async () => {
    const root = await owner();
    const id = (sqlite.query("SELECT id FROM people LIMIT 1").get() as { id: string }).id;
    const saved = addMemory(id, { text: "Atlas runs a marathon" });
    const response = await root.post(`/api/memory/${saved.id}/edit`, { text: "Atlas runs a Marathon" });
    expect(response.status).toBe(200);
    expect(sqlite.query("SELECT status, text FROM memory_records WHERE id = ?").get(saved.id)).toMatchObject({ status: "active", text: "Atlas runs a Marathon" });
    expect((sqlite.query("SELECT count(*) AS n FROM memory_records WHERE status = 'active' AND person = ?").get(id) as { n: number }).n).toBe(1);
  });

  test("an edit keeps the memory's start and end dates", async () => {
    const root = await owner();
    const id = (sqlite.query("SELECT id FROM people LIMIT 1").get() as { id: string }).id;
    const saved = addMemory(id, { text: "Sage is in Lisbon", valid_from: "2026-12-01T00:00:00.000Z", valid_to: "2026-12-20T00:00:00.000Z" });
    const response = await root.post(`/api/memory/${saved.id}/edit`, { text: "Sage is visiting Lisbon" });
    expect(response.status).toBe(200);
    const created = await response.json() as { id: string };
    expect(sqlite.query("SELECT valid_from, valid_to FROM memory_records WHERE id = ?").get(created.id)).toMatchObject({ valid_from: "2026-12-01T00:00:00.000Z", valid_to: "2026-12-20T00:00:00.000Z" });
  });
});

describe("POST /api/memory/:id/edit, who may edit what (memory-r2 D10, D11)", () => {
  test("the owner cannot rewrite another adult's memory", async () => {
    const root = await owner();
    const adult = await addPerson(root, "Atlas", "adult", "adultsecret");
    const saved = addMemory(adult.id);
    expect((await root.post(`/api/memory/${saved.id}/edit`, { text: "Sage typed this" })).status).toBe(403);
    expect(sqlite.query("SELECT status, text FROM memory_records WHERE id = ?").get(saved.id)).toMatchObject({ status: "active", text: "Old fact about the garden" });
  });

  test("the owner can still edit a child's memory; a person edits their own", async () => {
    const root = await owner();
    const kid = await addPerson(root, "Nova", "child");
    expect((await root.post(`/api/memory/${addMemory(kid.id).id}/edit`, { text: "Edited child memory" })).status).toBe(200);
    const adult = await addPerson(root, "Atlas", "adult", "adultsecret");
    expect((await (await login(adult.id, "adultsecret")).post(`/api/memory/${addMemory(adult.id).id}/edit`, { text: "Atlas edits his own" })).status).toBe(200);
  });

  test("a child cannot edit a household memory, adult-only or not; an adult can edit a readable one", async () => {
    const root = await owner();
    const kid = await addPerson(root, "Nova", "child");
    const ownerId = (sqlite.query("SELECT id FROM people WHERE display_name = 'Sage'").get() as { id: string }).id;
    const trash = addMemory(ownerId, { text: "The trash goes out on Tuesday night", scope: "household", person: null });
    const secret = addMemory(ownerId, { text: "The gift budget is two hundred dollars", scope: "household", person: null, child_disclosure: "adult_only" });
    const child = await login(kid.id);
    expect((await child.post(`/api/memory/${trash.id}/edit`, { text: "Nova's own sentence" })).status).toBe(403);
    expect((await child.post(`/api/memory/${secret.id}/edit`, { text: "Nova's own sentence" })).status).toBe(403);
    expect((await root.post(`/api/memory/${trash.id}/edit`, { text: "The trash goes out on Wednesday night" })).status).toBe(200);
  });
});
