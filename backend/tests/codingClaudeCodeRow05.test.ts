// Claude Code row 5: the session's live state (working, needs you, idle, failed), its last activity, and carrying on after Home restarts.
import { afterEach, describe, expect, test } from "bun:test";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { settleSessionsAtStartup } from "@/lib/codingSessions";
import { claudeApi, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
type View = { session: { state: string; last_activity_at: string; failure?: unknown } };
const RECORDED_SESSION = "7ca873e2-09d2-4ea8-8411-483ce535f849"; // the adapter's own id in the `start` recording

describe("Claude Code row 5: monitor and recover", () => {
  test("needs you while a card waits, idle when the turn ends, and the last activity moves forward", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    const read = async (): Promise<View> => (await (await api.client.get(`/api/code/sessions/${id}`)).json()) as View;
    const before = (await read()).session.last_activity_at;
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    const seen = new Set<string>();
    await until(async () => { seen.add((await read()).session.state); return pendingRequestsFor(api.actor.id, id).length === 1; });
    expect((await read()).session.state).toBe("needs_you");
    await api.client.post(`/api/code/sessions/${id}/requests/${pendingRequestsFor(api.actor.id, id)[0]!.request_id}`, { answer: "allow", scope: "once" });
    await until(async () => { const s = (await read()).session.state; seen.add(s); return s === "idle"; });
    expect([...seen].some((s) => s === "working" || s === "starting" || s === "queued" || s === "needs_you")).toBe(true);
    expect(Date.parse((await read()).session.last_activity_at)).toBeGreaterThanOrEqual(Date.parse(before));
  });
  test("failed: a signed-out program ends the turn as failed with a plain line that says what to do", async () => {
    const api = await claudeApi("signedout"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as View).session.state === "failed");
    const messages = JSON.stringify(await (await api.client.get(`/api/code/sessions/${id}/messages`)).json());
    expect(messages).toContain('"code":"outside_login"'); // the screen shows this code as the plain line (row 10 checks its words)
    expect(messages).not.toContain("Authentication required"); // the adapter's own text is never shown
  });
  test("after Home restarts, the next message loads the same program session by its stored id (kept in the person's trail, no login kept)", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "auto_edit", worker: "claude-code", confirm: "allow" }))).json()) as { id: string };
    const state = async (): Promise<string> => ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as View).session.state;
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(async () => { const open = pendingRequestsFor(api.actor.id, id)[0]; if (open) await api.client.post(`/api/code/sessions/${id}/requests/${open.request_id}`, { answer: "allow", scope: "once" }); return api.rig.sent().some((m) => m.method === "session/new") && (await state()) === "idle"; });
    settleSessionsAtStartup(); // what a restart does: nothing is running, every session is idle
    expect(await state()).toBe("idle");
    api.rig.use("resume");
    const from = api.rig.sent().length;
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "What word did you write?" });
    await until(() => api.rig.sent().slice(from).some((m) => m.method === "session/prompt" && !String(m.params.prompt[0].text).startsWith("/")));
    const load = api.rig.sent().slice(from).find((m) => m.method === "session/load")!;
    expect(load.params.sessionId).toBe(RECORDED_SESSION);
    await until(async () => (await state()) === "idle");
    expect(JSON.stringify(await (await api.client.get(`/api/code/sessions/${id}/messages`)).json())).toMatch(/done/i);
  });
});
