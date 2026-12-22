import { beforeEach, describe, expect, test } from "bun:test";
import { Conversation } from "@maipai/spec/gen/ts/conversation.js";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

function addCodingSession(id: string, personId: string) {
  const now = new Date().toISOString();
  db.insert(codingSessions).values({ id, personId, title: "Workspace", repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now }).run();
}

describe("conversation route response schemas with a coding workspace", () => {
  test("declared Conversation responses parse and GET keeps the workspace key", async () => {
    const client = new TestClient();
    const setup = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    expect(setup.status).toBe(201);
    const personId = ((await setup.json()) as { person: { id: string } }).person.id;
    addCodingSession("code-route-test", personId);

    const created = await client.post("/api/conversations", {});
    expect(created.status).toBe(201);
    const id = Conversation.parse(await created.json()).id;
    const attached = await client.put(`/api/conversations/${id}/workspace`, { session_id: "code-route-test" });
    expect(attached.status).toBe(200);

    const detail = await client.get(`/api/conversations/${id}`);
    expect(detail.status).toBe(200);
    const detailBody = await detail.json() as { coding_session_id: string | null };
    expect(detailBody.coding_session_id).toBe("code-route-test");
    expect(detailBody).not.toHaveProperty("coding_session_state");
    const list = await client.get("/api/conversations");
    expect(list.status).toBe(200);
    const summaries = await list.json() as Array<{ id: string; coding_session_id: string | null; coding_session_state: string | null }>;
    expect(summaries.find((row) => row.id === id)).toMatchObject({ coding_session_id: "code-route-test", coding_session_state: "idle" });
    expect(Conversation.safeParse(summaries[0]).success).toBe(false);

    for (const body of [
      { title: "Renamed" },
      { pinned: true },
      { archived: true },
      { folder_id: null },
      { mode: "research" },
      { settings: { response_style: "concise" } },
      { companion_id: null },
      { placement: "chat" },
    ]) {
      const fresh = await client.post("/api/conversations", {});
      const patchId = Conversation.parse(await fresh.json()).id;
      await client.put(`/api/conversations/${patchId}/workspace`, { session_id: "code-route-test" });
      const response = await client.request(`/api/conversations/${patchId}`, { method: "PATCH", body });
      expect(response.status, `${JSON.stringify(body)}: ${await response.clone().text()}`).toBe(200);
      Conversation.parse(await response.json());
    }

    const resumeChat = await client.post("/api/conversations", {});
    const resumeId = Conversation.parse(await resumeChat.json()).id;
    await client.put(`/api/conversations/${resumeId}/workspace`, { session_id: "code-route-test" });
    const resumed = await client.post(`/api/conversations/${resumeId}/resume`, {});
    expect(resumed.status).toBe(200);
    Conversation.parse(await resumed.json());
  });
});
