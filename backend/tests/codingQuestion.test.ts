// W2-A: the agent asks one numbered question with the ask_person tool. The event becomes a `question` part, the session reads needs_you until the
// person answers, and the answer goes out as the next message through the existing send path. Written first; fails until the pieces exist.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { getCodingSession } from "@/lib/codingSessions";
import { turnFinished } from "@/lib/codingTurns";
import { mapOpenCodeEvent, OPENCODE_TOOL_DIR } from "@/lib/codingOpencode";
import { listCodingMessages } from "@/lib/codingTranscript";
import type { CodingHost } from "@/lib/codingBridge";
import { TestClient } from "./client";
import { ENV, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
async function fresh(script?: (host: CodingHost) => Promise<void>) {
  rig = startRig(script ? { script } : {}); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
afterEach(() => rig?.restore());

const body = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV };
const make = async () => (await (await client.post("/api/code/sessions", body)).json()) as { id: string };
const ask = (host: CodingHost) => host.emit({ kind: "question", question: "Which branch should I fix?", options: ["main", "develop", "hotfix"] });
type QuestionPart = Extract<ReturnType<typeof listCodingMessages>[number]["parts"][number], { type: "question" }>;
const questionsOf = (personId: string, sessionId: string): QuestionPart[] =>
  listCodingMessages(personId, sessionId).flatMap((m) => m.parts).filter((p) => p.type === "question") as QuestionPart[];

describe("the agent asks a numbered question", () => {
  test("an ask_person event stores a question part and the session reads needs_you", async () => {
    await fresh(async (host) => { host.emit({ kind: "text", text: "One fact is missing." }); ask(host); });
    const s = await make();
    const sent = await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json() as { turn_id: string };
    await settled();
    const parts = questionsOf(actor.id, s.id);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ question: "Which branch should I fix?", options: ["main", "develop", "hotfix"] });
    expect(parts[0]!.request_id).toMatch(/^creq-/);
    expect(getCodingSession(actor, s.id)!.state).toBe("needs_you");
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    // The turn ended while the question waits: the session still reads needs_you.
    expect(getCodingSession(actor, s.id)!.state).toBe("needs_you");
  });
  test("the answer route sends the next message and marks the part answered", async () => {
    let asked = false;
    await fresh(async (host) => { if (!asked) { asked = true; ask(host); } });
    const s = await make();
    const sent = await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json() as { turn_id: string };
    await settled();
    const rid = questionsOf(actor.id, s.id)[0]!.request_id;
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    const res = await client.post(`/api/code/sessions/${s.id}/questions/${rid}`, { answer: "develop" });
    expect(res.status).toBe(202);
    await settled();
    expect(questionsOf(actor.id, s.id)[0]!.answered).toBe("develop");
    expect(rig.agent.calls.at(-1)?.message).toBe("develop");
    const user = listCodingMessages(actor.id, s.id).filter((m) => m.role === "user").at(-1);
    expect(user?.parts).toEqual([{ type: "text", text: "develop" }]);
  });
  test("a second answer is refused with what to do next", async () => {
    let asked = false;
    await fresh(async (host) => { if (!asked) { asked = true; ask(host); } });
    const s = await make();
    const sent = await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json() as { turn_id: string };
    await settled();
    const rid = questionsOf(actor.id, s.id)[0]!.request_id;
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    expect((await client.post(`/api/code/sessions/${s.id}/questions/${rid}`, { answer: "develop" })).status).toBe(202);
    await settled();
    const again = await client.post(`/api/code/sessions/${s.id}/questions/${rid}`, { answer: "main" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toMatch(/answered/i);
  });
  test("another person cannot answer", async () => {
    await fresh(async (host) => { ask(host); });
    const s = await make();
    await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json();
    await settled();
    const rid = questionsOf(actor.id, s.id)[0]!.request_id;
    const created = await client.post("/api/people", { displayName: "Nova", role: "adult", secret: "whatever123" });
    expect(created.status).toBe(201);
    const nova = new TestClient();
    await nova.post("/api/auth/verify-secret", { personId: ((await created.json()) as { id: string }).id, secret: "whatever123" });
    const res = await nova.post(`/api/code/sessions/${s.id}/questions/${rid}`, { answer: "main" });
    expect(res.status).toBe(404);
  });
});
test("options sent as a JSON string still make a question (seen from OpenCode 1.19.6)", () => {
  const events = mapOpenCodeEvent({ type: "tool_use", part: { tool: "ask_person", state: { status: "completed", input: { question: "Which color?", options: "[\"Red\", \"Blue\"]" } } } }).events;
  expect(events).toEqual([{ kind: "question", question: "Which color?", options: ["Red", "Blue"] }]);
});

test("the question tool is written outside the project", () => {
  expect(OPENCODE_TOOL_DIR.startsWith("/workspace")).toBe(false);
});
