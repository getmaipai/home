// Claude Code row 17: the watchdog. A silent turn, an ask nobody answers and too many sessions each end cleanly and leave no process.
import { afterEach, describe, expect, test } from "bun:test";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { __setBudgetMsForTests, __setExternalCapForTests } from "@/lib/codingTurns";
import { alive, claudeApi, claudeRig, runTurn, seenHost, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { __setBudgetMsForTests(null); __setExternalCapForTests(null); restore?.(); restore = null; });
const CAP = 2;

describe("Claude Code row 17: watchdog", () => {
  test("a turn that goes silent is ended, and its process is gone", async () => {
    const c = claudeRig("quiet", { quietMs: 300 });
    await expect(runTurn(c, seenHost().host)).rejects.toMatchObject({ reason: "outside_network" });
    await until(() => c.pids().every((p) => !alive(p)));
  }, 20_000);
  test("silence while a card waits for the person is not a hung turn", async () => {
    const c = claudeRig("deny", { quietMs: 300 });
    const h = seenHost(async () => { await new Promise((r) => setTimeout(r, 1200)); return "deny" as const; });
    await runTurn(c, h.host);
    expect(h.asked.length).toBeGreaterThan(0);
  }, 20_000);
  test("an ask nobody answers ends by the session's own time limit: the turn stops, the card closes, the process is gone", async () => {
    const api = await claudeApi("deny"); restore = api.restore; __setBudgetMsForTests(1500);
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    await until(async () => ["idle", "failed", "paused"].includes(((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state), 15_000);
    expect(pendingRequestsFor(api.actor.id, id)).toEqual([]);
    await until(() => api.rig.pids().every((p) => !alive(p)));
  }, 30_000);
  test("the cap on outside sessions at once: one more waits its turn instead of starting another program", async () => {
    const api = await claudeApi("cancel"); restore = api.restore; __setExternalCapForTests(CAP);
    const ids: string[] = [];
    for (let i = 0; i <= CAP; i++) { const { id } = (await (await api.client.post("/api/code/sessions", input({ title: `Job ${i}`, mode: "ask", worker: "claude-code" }))).json()) as { id: string }; ids.push(id); await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" }); }
    await until(() => api.rig.pids().length >= CAP);
    await new Promise((r) => setTimeout(r, 300));
    expect(api.rig.pids().filter(alive).length).toBe(CAP);
    const last = (await (await api.client.get(`/api/code/sessions/${ids.at(-1)}`)).json()) as { session: { state: string } };
    expect(last.session.state).toBe("queued");
    for (const id of ids) await api.client.post(`/api/code/sessions/${id}/stop`, {});
    await until(() => api.rig.pids().every((p) => !alive(p)));
  }, 40_000);
});
