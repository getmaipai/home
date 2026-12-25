import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { sqlite } from "@/db";
import { remember } from "@/lib/memory";
import type { PersonRow } from "@/types";

beforeEach(resetDb);

// MEM-04: editing a memory in place keeps the person's own words (evidence).
describe("POST /api/memory/:id/edit keeps evidence", () => {
  test("the replacement record carries the original evidence", async () => {
    const client = new TestClient();
    const setup = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    expect(setup.status).toBe(201);
    const me = sqlite.query("SELECT * FROM people ORDER BY rowid LIMIT 1").get() as PersonRow;
    const saved = remember(me, { text: "Likes a one-line weather summary", category: "preference", tier: "durable", scope: "person", person: me.id, importance: 0.6, source: "test", evidence: "I like a one-line weather summary" } as any);
    if (!saved.ok) throw new Error(saved.error);
    const response = await client.post(`/api/memory/${saved.value.id}/edit`, { text: "Likes a two-line weather summary" });
    expect(response.status).toBe(200);
    const replacement = await response.json() as { id: string };
    expect(sqlite.query("SELECT evidence FROM memory_records WHERE id = ?").get(replacement.id)).toEqual({ evidence: "I like a one-line weather summary" });
  });
});
