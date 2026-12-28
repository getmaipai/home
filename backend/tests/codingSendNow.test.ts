// W2-F: "Send now" on a waiting message. The promoted message moves to the front of the session's queue, the running turn stops at its next completed tool event,
// and that message runs next while the others keep their order. Written first; fails until `sendNow` exists.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { activeTurnOf, turnFinished, turnState } from "@/lib/codingTurns";
import { listCodingMessages } from "@/lib/codingTranscript";
import type { CodingHost } from "@/lib/codingBridge";
import { TestClient } from "./client";
import { ENV, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
const hosts: CodingHost[] = [];
async function fresh() {
  hosts.length = 0;
  rig = startRig({ script: async (host) => { hosts.push(host); } });
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
afterEach(() => rig?.restore());

const body = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV };
const make = async () => (await (await client.post("/api/code/sessions", body)).json()) as { id: string };
const userTexts = (sessionId: string): string[] => listCodingMessages(actor.id, sessionId).filter((m) => m.role === "user").map((m) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join(""));

describe("send now on a waiting message", () => {
  test("runs that message next and keeps the others in order", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    const two = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" })).json()) as { queued_message_id: string };
    const three = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "three" })).json()) as { queued_message_id: string };
    const res = await client.post(`/api/code/sessions/${s.id}/queue/${three.queued_message_id}/now`);
    expect(res.status).toBe(200);
    // The promoted message leads the queue; the other waiting message keeps its place behind it.
    const view = await (await client.get(`/api/code/sessions/${s.id}`)).json() as { queued: { id: string }[] };
    expect(view.queued.map((q) => q.id)).toEqual([three.queued_message_id, two.queued_message_id]);
    // The running turn stops at its next completed tool event; the promoted message runs next.
    const first = activeTurnOf(s.id)!;
    hosts[0]!.emit({ kind: "command", command: "npm test", exit_code: 0, duration_ms: 5 });
    await turnFinished(first); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "three"]);
    rig.agent.finishAll(); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "three", "two"]);
    rig.agent.finishAll(); await settled();
    expect(userTexts(s.id)).toEqual(["one", "three", "two"]);
  });
  test("on a worker that speaks the spec stream (Codex, Claude Code) the turn stops at the next tool_end, watchdog wrapper included", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    const two = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" })).json()) as { queued_message_id: string };
    const first = activeTurnOf(s.id)!;
    await client.post(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}/now`);
    hosts[0]!.stream!({ kind: "tool_start", detail: { tool_call_id: "c1", name: "execute" } });
    expect(turnState(first)).toBe("running"); // a tool step that has only started does not stop it
    hosts[0]!.stream!({ kind: "tool_end", detail: { tool_call_id: "c1", status: "done" } });
    await turnFinished(first); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "two"]);
    rig.agent.finishAll(); await settled();
  });
  test("the turn is not cut before a tool step ends", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    const two = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" })).json()) as { queued_message_id: string };
    const running = activeTurnOf(s.id)!;
    await client.post(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}/now`);
    // A text event is not a tool step: the turn keeps running.
    hosts[0]!.emit({ kind: "text", text: "still working" });
    await settled();
    expect(turnState(running)).toBe("running");
    // The next completed tool event ends the turn at the boundary, and the promoted message starts.
    hosts[0]!.emit({ kind: "file_write", path: "src/app.ts" });
    await turnFinished(running); await settled();
    expect(turnState(running)).toBe("cancelled");
    expect(activeTurnOf(s.id)).not.toBe(running);
    expect(rig.agent.calls.at(-1)?.message).toBe("two");
  });
  test("another person gets 404, and an unknown message gets 404", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    const two = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" })).json()) as { queued_message_id: string };
    expect((await client.post(`/api/code/sessions/${s.id}/queue/cqm-zzz9/now`)).status).toBe(404);
    const created = await client.post("/api/people", { displayName: "Nova", role: "adult", secret: "whatever123" });
    expect(created.status).toBe(201);
    const nova = new TestClient();
    await nova.post("/api/auth/verify-secret", { personId: ((await created.json()) as { id: string }).id, secret: "whatever123" });
    expect((await nova.post(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}/now`)).status).toBe(404);
  });
  test("Stop after Send now still stops everything", async () => {
    await fresh();
    const s = await make();
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "one" });
    await settled();
    const two = (await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "two" })).json()) as { queued_message_id: string };
    const running = activeTurnOf(s.id)!;
    await client.post(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}/now`);
    await client.post(`/api/code/sessions/${s.id}/stop`);
    await turnFinished(running); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one"]);
  });
});
