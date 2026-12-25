import { afterEach, beforeEach, expect, test } from "bun:test";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { structuredAllowed, __resetStructuredProofForTests } from "@/lib/engineStructuredState";
import { __resetProofFailuresForTests, runReadinessWithProof, type ProofAsk } from "@/lib/engineReadiness";
import type { StackCheckRun } from "@/lib/stack/types";

const run = (generation = 1): StackCheckRun => ({ at: "2026-12-23T00:00:00Z", ok: true, results: [], fitTogether: { ok: true, reason: null }, reason: null, generation });
const check = (generation = 1) => async () => ({ ok: true as const, value: run(generation) });
const timedOut: Awaited<ReturnType<ProofAsk>> = { ok: false, error: "the request timed out" };
const valid: Awaited<ReturnType<ProofAsk>> = { ok: true, text: '{"ok":"yes"}' };

// A fake engine that answers each proof request from a script, through the real readiness path.
function engine(script: Array<Awaited<ReturnType<ProofAsk>>>) {
  let asks = 0;
  const ask: ProofAsk = async () => script[Math.min(asks++, script.length - 1)] ?? timedOut;
  return { ask, asks: () => asks };
}
const maintenance = (e: { ask: ProofAsk }, generation = 1) => runReadinessWithProof({ check: check(generation), ask: e.ask, listeners: () => [] });

beforeEach(() => { __resetProofFailuresForTests(); __resetStructuredProofForTests(); __resetPortOwnershipForTests(); });
afterEach(() => { __resetProofFailuresForTests(); __resetStructuredProofForTests(); __resetPortOwnershipForTests(); });

test("one timed-out proof turn does not switch structured output off, and the next run proves it", async () => {
  const e = engine([timedOut, valid]);
  const first = await maintenance(e);
  if (!first.ok) throw new Error("expected a report");
  expect(first.structured).toBe("unproven");
  expect(structuredAllowed()).toBe(true);
  const second = await maintenance(e);
  if (!second.ok) throw new Error("expected a report");
  expect(second.structured).toBe("ready");
  expect(e.asks()).toBe(2);
  expect(structuredAllowed()).toBe(true);
});

test("a timeout, then a success, then a timeout does not accumulate into a switch-off", async () => {
  const e = engine([timedOut, valid]);
  await maintenance(e);
  await maintenance(e);
  __resetStructuredProofForTests();
  const e2 = engine([timedOut]);
  await maintenance(e2);
  expect(structuredAllowed()).toBe(true);
});

test("repeated proof failures on the same engine start still switch structured output off", async () => {
  const e = engine([timedOut]);
  await maintenance(e);
  expect(structuredAllowed()).toBe(true);
  const second = await maintenance(e);
  if (!second.ok) throw new Error("expected a report");
  expect(second.structured).toBe("not_structured");
  expect(second.structuredReason).toContain("timed out");
  expect(structuredAllowed()).toBe(false);
});

test("an answer that is not valid JSON still switches it off at once", async () => {
  const report = await maintenance(engine([{ ok: true, text: "Sure! ok" }]));
  if (!report.ok) throw new Error("expected a report");
  expect(report.structured).toBe("not_structured");
  expect(structuredAllowed()).toBe(false);
});

test("a failure on one engine start does not count toward the next start", async () => {
  const e = engine([timedOut]);
  await maintenance(e, 1);
  await maintenance(e, 2);
  expect(structuredAllowed()).toBe(true);
});
