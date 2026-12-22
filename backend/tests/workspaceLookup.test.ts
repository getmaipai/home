import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

function addSession(id: string, personId: string) {
  const now = new Date().toISOString();
  db.insert(codingSessions).values({ id, personId, title: "Workspace", repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:testtest", updatedAt: now }).run();
}

describe("GET /api/conversations/by-workspace/:sessionId", () => {
  test("returns the conversation that holds the workspace, for its owner", async () => {
    const client = new TestClient();
    const setup = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const personId = ((await setup.json()) as { person: { id: string } }).person.id;
    addSession("csess-lookup01", personId);
    const created = await client.post("/api/conversations", {});
    const id = ((await created.json()) as { id: string }).id;
    expect((await client.put(`/api/conversations/${id}/workspace`, { session_id: "csess-lookup01" })).status).toBe(200);
    const res = await client.get("/api/conversations/by-workspace/csess-lookup01");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ conversation_id: id });
  });

  test("a session with no conversation yet is a 404, and so is an unknown id", async () => {
    const client = new TestClient();
    const setup = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const personId = ((await setup.json()) as { person: { id: string } }).person.id;
    addSession("csess-lookup02", personId);
    expect((await client.get("/api/conversations/by-workspace/csess-lookup02")).status).toBe(404);
    expect((await client.get("/api/conversations/by-workspace/csess-nothere")).status).toBe(404);
  });

  test("needs a session: signed out is refused", async () => {
    const client = new TestClient();
    expect((await client.get("/api/conversations/by-workspace/csess-lookup01")).status).toBe(401);
  });
});
