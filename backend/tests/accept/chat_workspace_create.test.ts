import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { db } from "@/db";
import { conversations, codingSessions, people } from "@/db/schema";
import { createConversation } from "@/lib/conversationHistory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { setCodingRuntime } from "@/lib/codingTurns";
import { fakeAgent, fakeSandbox } from "../codingFakes";
import type { PersonRow } from "@/types";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { DEFAULT_CODING_ENVIRONMENT_ID } from "@/lib/codingSessions";
let actor: PersonRow;

// Step 4 contract: session creation and attachment are one operation on the existing chat.
describe("create a workspace from chat", () => {
  beforeEach(() => { resetDb(); const id = newPersonId(); const at = new Date().toISOString(); actor = db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow; setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox }); });
  test("creates one session for the existing conversation and queues the first task", async () => {
    const created = createConversation(actor, { surface: "chat" }); if (!created.ok) throw new Error("chat create failed");
    const client = new TestClient(); const token = `token-${actor.id}`; const { createHash } = await import("node:crypto");
    const { sessions: authSessions } = await import("@/db/schema"); const at = new Date().toISOString(); db.insert(authSessions).values({ id: `auth-${actor.id}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run(); client.setCookieForTests(token);
    const chat = created.value.id;
    const response = await client.post(`/api/conversations/${chat}/workspace/create`, { session: { title: "Garden", repo: { kind: "none", base_branch: "main", work_branch: "garden" }, environment_id: DEFAULT_CODING_ENVIRONMENT_ID, mode: "ask", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [] }, first_task: "Fix the garden tests" });
    if (response.status !== 201) throw new Error(`create failed ${response.status}: ${await response.clone().text()}`);
    const sessions = db.select().from(codingSessions).all();
    expect(sessions).toHaveLength(1);
    expect(db.select().from(conversations).all().filter((row) => row.id === chat)[0]?.codingSessionId).toBe(sessions[0]?.id);
    expect(db.select().from(conversations).all().filter((row) => row.codingSessionId === sessions[0]?.id)).toHaveLength(1);
    expect((await client.get(`/api/code/sessions/${sessions[0]?.id}/messages`)).text()).toBeTruthy();
  });
});
