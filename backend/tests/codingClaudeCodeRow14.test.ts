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
  test("queued by default, listed, taken back; send now cancels the run and prompts again on the same session", async () => {
    const api = await claudeApi("cancel"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "auto_edit", worker: "claude-code", confirm: "allow" }))).json()) as { id: string };
    const read = async (): Promise<View> => (await (await api.client.get(`/api/code/sessions/${id}`)).json()) as View;
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(async () => { const open = pendingRequestsFor(api.actor.id, id)[0]; if (open) await api.client.post(`/api/code/sessions/${id}/requests/${open.request_id}`, { answer: "allow", scope: "once" }); return api.rig.sent().some((m) => m.method === "session/prompt" && !String(m.params.prompt[0].text).startsWith("/")); });
    const first = (await (await api.client.post(`/api/code/sessions/${id}/messages`, { text: "also add a test" })).json()) as { queued_message_id?: string; turn_id?: string };
    expect(first.queued_message_id).toBeTruthy(); expect(first.turn_id).toBeUndefined();
    expect((await read()).queued.map((q) => q.text)).toEqual(["also add a test"]);
    expect((await api.client.delete(`/api/code/sessions/${id}/queue/${first.queued_message_id}`)).status).toBe(200);
    expect((await read()).queued).toEqual([]);
    const second = (await (await api.client.post(`/api/code/sessions/${id}/messages`, { text: "stop that, use tabs" })).json()) as { queued_message_id: string };
    const running = api.rig.pids().at(-1)!; const from = api.rig.sent().length;
    api.rig.use("resume");
    expect((await api.client.post(`/api/code/sessions/${id}/queue/${second.queued_message_id}/now`, {})).status).toBe(200);
    await until(() => api.rig.sent().slice(from).some((m) => m.method === "session/prompt" && String(m.params.prompt[0].text).includes("use tabs")));
    const after = api.rig.sent().slice(from).map((m) => m.method);
    expect(after.indexOf("session/cancel")).toBeGreaterThanOrEqual(0);
    expect(after.indexOf("session/load")).toBeGreaterThan(after.indexOf("session/cancel"));
    await until(() => !alive(running));
    expect((await read()).queued).toEqual([]);
  }, 30_000);
  test("what the program supports is said in one plain line", () => {
    expect(CLAUDE_SEND_NOW).toMatch(/one message at a time.*stops.*sends/i);
  });
});
