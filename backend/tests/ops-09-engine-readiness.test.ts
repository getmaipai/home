import { afterEach, beforeEach, expect, test } from "bun:test";
import { __recordOwnedPortForTests, __resetPortOwnershipForTests } from "@/lib/sidecars";
import { ENGINE_READY_BUDGET_MS } from "@/lib/timeouts";
import { structuredAllowed, __resetStructuredProofForTests } from "@/lib/engineStructuredState";
import { __resetProofFailuresForTests, createReadinessBudget, runReadinessWithProof, type ProofAsk } from "@/lib/engineReadiness";
import type { StackCheckRun } from "@/lib/stack/types";

const run = (over: Partial<StackCheckRun> = {}): StackCheckRun => ({ at: "2026-12-23T00:00:00Z", ok: true, results: [], fitTogether: { ok: true, reason: null }, reason: null, generation: 1, ...over });
const checkOk = (r: StackCheckRun = run()) => async () => ({ ok: true as const, value: r });
const valid: ProofAsk = async () => ({ ok: true, text: '{"ok":"yes"}' });

beforeEach(() => { __resetProofFailuresForTests(); __resetStructuredProofForTests(); __resetPortOwnershipForTests(); });
afterEach(() => { __resetStructuredProofForTests(); __resetPortOwnershipForTests(); });

test("valid JSON matching the schema marks the engine ready for structured output", async () => {
  const report = await runReadinessWithProof({ check: checkOk(), ask: valid, listeners: () => [] });
  expect(report.ok).toBe(true);
  if (!report.ok) return;
  expect(report.structured).toBe("ready");
  expect(report.structuredReason).toBeNull();
  expect(structuredAllowed()).toBe(true);
});

test("text that is not JSON marks the engine ready but not structured, with a plain reason, and turns drop the schema", async () => {
  const report = await runReadinessWithProof({ check: checkOk(), ask: async () => ({ ok: true, text: "Sure! ok" }), listeners: () => [] });
  if (!report.ok) throw new Error("expected a report");
  expect(report.structured).toBe("not_structured");
  expect(report.structuredReason).toContain("not valid JSON");
  expect(structuredAllowed()).toBe(false);
});

test("JSON missing the required field, or carrying an extra one, is not structured", async () => {
  for (const text of ['{"nope":"x"}', '{"ok":3}', '{"ok":"a","extra":1}', "[]", "null"]) {
    __resetStructuredProofForTests();
    const report = await runReadinessWithProof({ check: checkOk(), ask: async () => ({ ok: true, text }), listeners: () => [] });
    if (!report.ok) throw new Error("expected a report");
    expect(report.structured).toBe("not_structured");
  }
});

test("a failed request twice in a row is not structured; an error never throws out of the check", async () => {
  const ask: ProofAsk = async () => ({ ok: false, error: "engine said no" });
  await runReadinessWithProof({ check: checkOk(), ask, listeners: () => [] });
  const report = await runReadinessWithProof({ check: checkOk(), ask, listeners: () => [] });
  if (!report.ok) throw new Error("expected a report");
  expect(report.structured).toBe("not_structured");
  expect(report.structuredReason).toContain("engine said no");
});

test("the proof is cached per engine start and re-proved when the start (generation) changes", async () => {
  let asks = 0;
  const ask: ProofAsk = async () => { asks++; return { ok: true, text: asks === 1 ? '{"ok":"y"}' : "plain" }; };
  await runReadinessWithProof({ check: checkOk(run({ generation: 4 })), ask, listeners: () => [] });
  const again = await runReadinessWithProof({ check: checkOk(run({ generation: 4 })), ask, listeners: () => [] });
  expect(asks).toBe(1);
  if (!again.ok) throw new Error("expected a report");
  expect(again.structured).toBe("ready");
  const restarted = await runReadinessWithProof({ check: checkOk(run({ generation: 5 })), ask, listeners: () => [] });
  expect(asks).toBe(2);
  if (!restarted.ok) throw new Error("expected a report");
  expect(restarted.structured).toBe("not_structured");
});

test("a failed readiness run sends no structured request", async () => {
  let asks = 0;
  const report = await runReadinessWithProof({ check: checkOk(run({ ok: false, reason: "chat did not load" })), ask: async () => { asks++; return { ok: true, text: "{}" }; }, listeners: () => [] });
  expect(asks).toBe(0);
  if (!report.ok) throw new Error("expected a report");
  expect(report.structured).toBe("unproven");
});

test("a Stack that did not answer returns its failure unchanged", async () => {
  const report = await runReadinessWithProof({ check: async () => ({ ok: false as const, error: "stack down", status: 503 } as never), ask: valid, listeners: () => [] });
  expect(report.ok).toBe(false);
});

test("the readiness wait and the proof share one named budget", async () => {
  let t = 1_000;
  const seen: number[] = [];
  const check = async (signal: AbortSignal | undefined, budgetMs: number) => { seen.push(budgetMs); t += 40_000; return { ok: true as const, value: run() }; };
  const ask: ProofAsk = async (timeoutMs) => { seen.push(timeoutMs); return { ok: true, text: '{"ok":"y"}' }; };
  await runReadinessWithProof({ check, ask, listeners: () => [], now: () => t });
  expect(seen[0]).toBe(ENGINE_READY_BUDGET_MS);
  expect(seen[1]).toBe(ENGINE_READY_BUDGET_MS - 40_000);
});

test("an exhausted budget leaves the proof unproven and uncached", async () => {
  let t = 0;
  let asks = 0;
  const check = async () => { t += ENGINE_READY_BUDGET_MS; return { ok: true as const, value: run() }; };
  const report = await runReadinessWithProof({ check, ask: async () => { asks++; return { ok: true, text: "{}" }; }, listeners: () => [], now: () => t });
  expect(asks).toBe(0);
  if (!report.ok) throw new Error("expected a report");
  expect(report.structured).toBe("unproven");
  expect(report.structuredReason).toContain("time");
  expect(structuredAllowed()).toBe(true);
});

test("budget helper reports what is left", () => {
  let t = 0;
  const budget = createReadinessBudget(1000, () => t);
  t = 400;
  expect(budget.remainingMs()).toBe(600);
  t = 5000;
  expect(budget.remainingMs()).toBe(0);
});

test("a port held by our own recorded child reads as our own previous engine, with its pid", async () => {
  __recordOwnedPortForTests(8788, 4242);
  const report = await runReadinessWithProof({ check: checkOk(), ask: valid, listeners: (port) => (port === 8788 ? [4242] : []) });
  if (!report.ok) throw new Error("expected a report");
  expect(report.portNotes).toEqual(["our own previous engine is still running (pid 4242)"]);
});

test("a port held by a pid we did not record reads as another program, never by name", async () => {
  __recordOwnedPortForTests(8788, 4242);
  const report = await runReadinessWithProof({ check: checkOk(), ask: valid, listeners: () => [9999] });
  if (!report.ok) throw new Error("expected a report");
  expect(report.portNotes).toEqual(["another program holds port 8788 (pid 9999)"]);
});

test("a recorded port nobody holds says nothing", async () => {
  __recordOwnedPortForTests(8788, 4242);
  const report = await runReadinessWithProof({ check: checkOk(), ask: valid, listeners: () => [] });
  if (!report.ok) throw new Error("expected a report");
  expect(report.portNotes).toEqual([]);
});
