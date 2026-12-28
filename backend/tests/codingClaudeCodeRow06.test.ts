// Claude Code row 6: per-turn tokens, the weekly limit with its reset time, no five hour meter, and never a cost (a login is not billed per token).
import { afterEach, describe, expect, test } from "bun:test";
import { CLAUDE_LIMIT_LABEL, claudeLimitReached } from "@/lib/codingWorkers/claudeCode";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { claudeApi, claudeRig, runTurn, seenHost, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

describe("Claude Code row 6: usage", () => {
  test("the turn reports its tokens and the weekly limit (percent and reset time); no five hour window, no cost", async () => {
    const rig = claudeRig("start"); const seen = seenHost();
    const result = await runTurn(rig, seen.host);
    const usage = seen.streamed.filter((e) => e.kind === "usage").pop()!.detail as { input_tokens: number; output_tokens: number; cached_tokens?: number; limits?: { window: string; used_percent: number; resets_at?: string }[]; cost_usd?: number };
    expect(usage.input_tokens).toBe(4); expect(usage.output_tokens).toBe(238); expect(usage.cached_tokens).toBeGreaterThan(1000);
    expect(result.usage).toEqual({ input_tokens: 4, output_tokens: 238 });
    expect(usage.limits).toEqual([{ window: "seven_day", used_percent: 29, resets_at: "2026-12-26T17:00:00.000Z" }]);
    expect(usage.limits!.some((l) => l.window === "five_hour")).toBe(false);
    expect("cost_usd" in usage).toBe(false);
    expect(JSON.stringify(seen.streamed)).not.toMatch(/cost|USD/);
  });
  test("the meter's words: the weekly window has a plain name; a rejected status reads as limit reached", () => {
    expect(CLAUDE_LIMIT_LABEL.seven_day).toBe("Weekly limit");
    expect(claudeLimitReached({ _meta: { "_claude/rateLimit": { status: "allowed" } } })).toBe(false);
    expect(claudeLimitReached({ _meta: { "_claude/rateLimit": { status: "rejected" } } })).toBe(true);
    expect(claudeLimitReached({})).toBe(false);
  });
  test("through Home's routes: the session's trail holds the usage event with the limit, and the session totals count the turn; no cost anywhere", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    await api.client.post(`/api/code/sessions/${id}/requests/${pendingRequestsFor(api.actor.id, id)[0]!.request_id}`, { answer: "allow", scope: "once" });
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state === "idle");
    const events = (await (await api.client.get(`/api/code/sessions/${id}/events`)).json()) as { events?: { kind: string; detail: any }[] } | { kind: string; detail: any }[];
    const list = Array.isArray(events) ? events : events.events ?? [];
    const usage = list.filter((e) => e.kind === "usage").pop()!;
    expect(usage.detail.limits[0]).toMatchObject({ window: "seven_day", used_percent: 29 });
    const view = JSON.stringify(await (await api.client.get(`/api/code/sessions/${id}`)).json());
    expect(view).toContain("238"); expect(view + JSON.stringify(list)).not.toMatch(/cost_usd|"cost"/);
  });
});
