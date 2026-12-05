// STUDIO-ACCEPT-01 (the tier acceptance workload): the pure half. The plan for each hardware tier, the limits a tier must meet and the
// verdict over what a run observed. No Stack, no network: tierWorkload.ts drives the engines and fills `TierObservation`; this file decides.
// A run that did not measure every planned step is "incomplete", never a pass. Limits are starting values; the numbers a real run records
// in dev.md replace them (limits are declared here once; the Stack governor's own limits are read, never copied).
export type StepId = "voice" | "typed" | "photo" | "picture";
export interface TierSpec { name: string; steps: StepId[]; limits: Record<StepId, StepLimits> }
export interface StepLimits { firstUsefulMs: number; firstSpokenMs: number | null; peakMemMb: number; cancelMs: number }
export interface TierObservation { step: StepId; firstUsefulMs: number | null; firstSpokenMs: number | null; peakMemMb: number | null; cancelMs: number | null }

const L = (firstUsefulMs: number, peakMemMb: number, firstSpokenMs: number | null = null, cancelMs = 2000): StepLimits => ({ firstUsefulMs, firstSpokenMs, peakMemMb, cancelMs });

export const TIER_WORKLOADS: Record<number, TierSpec> = {
  1: { name: "Tier 1 (24 GB Mac): one voice and one typed conversation, plus one photo turn and one picture job", steps: ["voice", "typed", "photo", "picture"],
    limits: { voice: L(2500, 20000, 1800), typed: L(3000, 20000), photo: L(8000, 21000), picture: L(60000, 22000, null, 5000) } },
  2: { name: "Tier 2: one conversation with speech plus one photo or picture job", steps: ["voice", "typed", "photo", "picture"],
    limits: { voice: L(2000, 40000, 1500), typed: L(2500, 40000), photo: L(6000, 44000), picture: L(45000, 46000, null, 5000) } },
  3: { name: "Tier 3 (the Studio): two conversations with speech, a photo and a picture job at once", steps: ["voice", "typed", "photo", "picture"],
    limits: { voice: L(1500, 90000, 1200), typed: L(2000, 90000), photo: L(5000, 100000), picture: L(30000, 110000, null, 5000) } },
};

export interface PlannedStep { id: StepId; label: string }
export function planSteps(tier: number): PlannedStep[] {
  const spec = TIER_WORKLOADS[tier];
  if (!spec) throw new Error(`Tier ${tier} is not defined. Pick 1, 2 or 3.`);
  const out: PlannedStep[] = spec.steps.map((id) => ({ id, label: id }));
  // Tier 3 runs two conversations with speech at once: a second voice and a second typed one.
  if (tier === 3) out.push({ id: "voice", label: "voice 2" }, { id: "typed", label: "typed 2" });
  return out;
}

export interface TierResult { tier: number; verdict: "pass" | "fail" | "incomplete"; failures: string[]; missing: StepId[]; rows: Array<TierObservation & { ok: boolean }> }

export function evaluateTier(tier: number, observed: readonly TierObservation[]): TierResult {
  const spec = TIER_WORKLOADS[tier];
  if (!spec) throw new Error(`Tier ${tier} is not defined. Pick 1, 2 or 3.`);
  const failures: string[] = [];
  const rows = observed.map((o) => {
    const lim = spec.limits[o.step];
    const bad: string[] = [];
    if (o.firstUsefulMs !== null && o.firstUsefulMs > lim.firstUsefulMs) bad.push(`${o.step}: first useful answer ${o.firstUsefulMs} ms is over ${lim.firstUsefulMs} ms`);
    if (lim.firstSpokenMs !== null && o.firstSpokenMs !== null && o.firstSpokenMs > lim.firstSpokenMs) bad.push(`${o.step}: first spoken word ${o.firstSpokenMs} ms is over ${lim.firstSpokenMs} ms`);
    if (o.peakMemMb !== null && o.peakMemMb > lim.peakMemMb) bad.push(`${o.step}: peak memory ${o.peakMemMb} MB is over ${lim.peakMemMb} MB`);
    if (o.cancelMs !== null && o.cancelMs > lim.cancelMs) bad.push(`${o.step}: cancellation took ${o.cancelMs} ms, over ${lim.cancelMs} ms`);
    failures.push(...bad);
    return { ...o, ok: bad.length === 0 };
  });
  const seen = new Set(observed.map((o) => o.step));
  const missing = spec.steps.filter((s) => !seen.has(s));
  return { tier, verdict: failures.length ? "fail" : missing.length ? "incomplete" : "pass", failures, missing, rows };
}

const cell = (v: number | null): string => (v === null ? "n/a" : String(v));
export function renderTierReport(result: TierResult, opts: { standIn?: string } = {}): string {
  const lines = [`# Tier ${result.tier} acceptance workload: ${result.verdict.toUpperCase()}`, ""];
  if (opts.standIn) lines.push(`Marked stand-in: ${opts.standIn}. Do not set limits from this run.`, "");
  lines.push("| step | first useful (ms) | first spoken (ms) | peak memory (MB) | cancel (ms) | within limits |", "|---|---|---|---|---|---|");
  for (const r of result.rows) lines.push(`| ${r.step} | ${cell(r.firstUsefulMs)} | ${cell(r.firstSpokenMs)} | ${cell(r.peakMemMb)} | ${cell(r.cancelMs)} | ${r.ok ? "yes" : "no"} |`);
  if (result.missing.length) lines.push("", `Not measured: ${result.missing.join(", ")}. The run is incomplete.`);
  if (result.failures.length) lines.push("", ...result.failures.map((f) => `- ${f}`));
  return lines.join("\n") + "\n";
}
