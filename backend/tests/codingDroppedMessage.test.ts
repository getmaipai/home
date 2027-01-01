// A message whose turn cannot start used to vanish: the queue was cleared and only a log line was written. It must stay
// in the thread with the reason and what to do.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { queueFirstCodingMessage, setCodingRuntime, startFirstCodingMessage } from "@/lib/codingTurns";
import { TestClient } from "./client";
import { ENV, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

const REASON = "This coding agent is not installed on this home yet. Ask an admin to install the coding component with the Stack, then try again.";
type Part = { type: string; text?: string };
type Message = { role: string; parts: Part[] };

describe("a first message whose turn cannot start", () => {
  test("stays in the thread, followed by why it was not sent and what to do", async () => {
    rig = startRig({ script: async () => {} });
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const made = (await (await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV })).json()) as { id: string };
    setCodingRuntime({ agent: { ...rig.agent.agent, ready: () => REASON }, sandbox: rig.sandbox.sandbox });
    queueFirstCodingMessage(actor.id, made.id, "Add a footer to the page");
    startFirstCodingMessage(actor.id, made.id);
    const messages = (await (await client.get(`/api/code/sessions/${made.id}/messages`)).json()) as Message[];
    expect(messages.map((m) => m.role)).toEqual(["user", "agent"]);
    expect(messages[0]!.parts[0]!.text).toBe("Add a footer to the page");
    expect(messages[1]!.parts[0]).toMatchObject({ type: "notice", text: `Your message was not sent. ${REASON}` });
  });
});
