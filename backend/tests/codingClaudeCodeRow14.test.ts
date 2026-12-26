// Claude Code row 14: a message sent while it works waits in the queue (shown, can be taken back) and is sent when the turn ends.
// "Send now" stops the run in flight and sends the message on the same program session. The program takes one prompt at a time through Home.
import { afterEach, describe, expect, test } from "bun:test";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { CLAUDE_SEND_NOW } from "@/lib/codingWorkers/claudeCode";
import { alive, claudeApi, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
type View = { session: { state: string }; queued: { id: string; text: string }[] };

describe("Claude Code row 14: a message while it works", () => {
  test("queued by default, listed, taken back; send now ends the run at its next finished step and prompts again on the same program session", async () => {
    const api = await claudeApi("cancel"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    const read = async (): Promise<View> => (await (await api.client.get(`/api/code/sessions/${id}`)).json()) as View;
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Run sleep 120." });
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1); // the run is in flight: the program waits for an answer
    const first = (await (await api.client.post(`/api/code/sessions/${id}/messages`, { text: "also add a test" })).json()) as { queued_message_id?: string; turn_id?: string };
    expect(first.queued_message_id).toBeTruthy(); expect(first.turn_id).toBeUndefined();
    expect((await read()).queued.map((q) => q.text)).toEqual(["also add a test"]);
    expect((await api.client.delete(`/api/code/sessions/${id}/queue/${first.queued_message_id}`)).status).toBe(200);
    expect((await read()).queued).toEqual([]);
    const second = (await (await api.client.post(`/api/code/sessions/${id}/messages`, { text: "stop that, use tabs" })).json()) as { queued_message_id: string };
    const running = api.rig.pids().at(-1)!; const from = api.rig.sent().length;
    api.rig.use("resume");
    expect((await api.client.post(`/api/code/sessions/${id}/queue/${second.queued_message_id}/now`, {})).status).toBe(200);
    // Home stops the run at its next finished step: answering the waiting card lets that step finish.
    await api.client.post(`/api/code/sessions/${id}/requests/${pendingRequestsFor(api.actor.id, id)[0]!.request_id}`, { answer: "allow", scope: "once" });
    await until(() => api.rig.sent().slice(from).some((m) => m.method === "session/prompt" && String(m.params.prompt[0].text).includes("use tabs")));
    const after = api.rig.sent().slice(from);
    expect(after.some((m) => m.method === "session/cancel")).toBe(true);
    expect(after.find((m) => m.method === "session/load")!.params.sessionId).toBe("7ca873e2-09d2-4ea8-8411-483ce535f849");
    await until(() => !alive(running));
    expect((await read()).queued).toEqual([]);
  }, 30_000);
  test("what the program supports is said in one plain line", () => {
    expect(CLAUDE_SEND_NOW).toMatch(/one message at a time.*stops.*next finished step.*sends/i);
  });
});
