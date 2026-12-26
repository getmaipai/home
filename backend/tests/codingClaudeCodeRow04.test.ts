// Claude Code row 4: Stop cancels a running turn, ending the session leaves nothing running, and the adapter process is gone after every turn (no orphan).
import { afterEach, describe, expect, test } from "bun:test";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { alive, claudeApi, claudeRig, runTurn, seenHost, until, wait } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

describe("Claude Code row 4: stop", () => {
  test("Stop sends the program its cancel, the turn returns, and the adapter process is gone", async () => {
    const rig = claudeRig("cancel"); const control = new AbortController();
    const seen = seenHost(() => { setTimeout(() => control.abort(), 150); return "allow"; });
    expect(await runTurn(rig, seen.host, "Run sleep 120.", control.signal)).toEqual({});
    expect(rig.sent().some((m) => m.method === "session/cancel")).toBe(true);
    const [pid] = rig.pids(); expect(pid).toBeGreaterThan(0);
    await until(() => !alive(pid!), 6000);
  });
  test("a finished turn leaves no process either: each turn starts its own and closes it", async () => {
    const rig = claudeRig("start"); await runTurn(rig, seenHost().host);
    const [pid] = rig.pids(); await until(() => !alive(pid!), 6000);
  });
  test("through Home's routes: POST stop on a session that waits for an answer ends the turn, the card is gone and the session reads idle", async () => {
    const api = await claudeApi("cancel"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Run sleep 120." });
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    expect((await api.client.post(`/api/code/sessions/${id}/stop`, {})).status).toBe(200);
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state === "idle");
    expect(pendingRequestsFor(api.actor.id, id)).toHaveLength(0);
    await until(() => api.rig.pids().every((pid) => !alive(pid)), 6000);
  });
  test("through Home's routes: deleting the session while it works ends it; nothing is left running", async () => {
    const api = await claudeApi("cancel"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "Run sleep 120." });
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    expect((await api.client.delete(`/api/code/sessions/${id}`)).status).toBeLessThan(300);
    await wait(50);
    expect((await api.client.get(`/api/code/sessions/${id}`)).status).toBe(404);
    await until(() => api.rig.pids().length > 0 && api.rig.pids().every((pid) => !alive(pid)), 6000);
  });
});
