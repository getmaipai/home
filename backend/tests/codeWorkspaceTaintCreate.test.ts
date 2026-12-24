// CODE-08 C6: the third way a conversation gets a workspace (start one from chat) also leaves it untrusted.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createConversation } from "@/lib/conversationHistory";
import { getConversationTaint } from "@/lib/accounts/taintConversation";
import { TestClient } from "./client";
import { ENV, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient;
beforeEach(async () => { rig = startRig(); client = new TestClient(); await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" }); });
afterEach(() => rig.restore());

describe("CODE-08 C6: a workspace started from chat is untrusted", () => {
  test("POST /workspace/create leaves the chat untrusted", async () => {
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const created = createConversation(sage as never, { surface: "chat" }); if (!created.ok) throw new Error("chat create failed");
    const id = created.value.id;
    expect(getConversationTaint(id).untrusted).toBe(false);
    const res = await client.post(`/api/conversations/${id}/workspace/create`, { session: { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV }, first_task: "fix the thermostat" });
    expect(res.status).toBe(201);
    expect(getConversationTaint(id).untrusted).toBe(true);
  });
});
