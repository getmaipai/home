// Claude Code row 8: how full the session's context is, and what the person reads as it fills (Claude Code shortens its own memory at the limit).
import { afterEach, describe, expect, test } from "bun:test";
import { contextMeterOf } from "@/lib/codingOutside";
import { claudeContextNote, claudeContextPercent } from "@/lib/codingWorkers/claudeCode";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { SESSION, claudeApi, claudeRig, runTurn, seenHost, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

describe("Claude Code row 8: context", () => {
  test("the program's own reading becomes the meter: tokens used of the window, never a usage event", async () => {
    const rig = claudeRig("start"); const seen = seenHost(); await runTurn(rig, seen.host);
    const meter = contextMeterOf(SESSION)!;
    expect(meter.size).toBe(1_000_000); expect(meter.used).toBeGreaterThan(30_000); expect(meter.used).toBeLessThan(40_000);
    expect(claudeContextPercent(meter)).toBe(3);
    expect(seen.streamed.filter((e) => e.kind === "usage").every((e) => e.detail.input_tokens !== meter.used)).toBe(true);
  });
  test("as it fills the person is told what will happen; below four fifths nothing is said", () => {
    expect(claudeContextNote({ used: 100, size: 1000 })).toBeNull();
    expect(claudeContextNote(null)).toBeNull();
    expect(claudeContextNote({ used: 850, size: 1000 })).toMatch(/getting long.*shorten its memory/);
    expect(claudeContextNote({ used: 970, size: 1000 })).toMatch(/almost out of room.*Start a new session/);
    expect(claudeContextPercent({ used: 5000, size: 1000 })).toBe(100);
  });
  test("through Home's routes: GET the session carries the meter after a turn", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    expect(((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { context_meter: unknown }).context_meter).toBeNull();
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    await api.client.post(`/api/code/sessions/${id}/requests/${pendingRequestsFor(api.actor.id, id)[0]!.request_id}`, { answer: "allow", scope: "once" });
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state === "idle");
    const view = (await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { context_meter: { used: number; size: number } | null };
    expect(view.context_meter?.size).toBe(1_000_000); expect(view.context_meter!.used).toBeGreaterThan(30_000);
  });
});
