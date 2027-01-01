// Intent: say in one line whether the checks are still fast, so a slow check is noticed the day it slows down (GATE-SPEED-05).
// On 2027-01-01 a session's full check had crept to 45 to 80 minutes over three months and nothing reported it.
// Usage: bun scripts/gate/speedBudget.ts [runs.jsonl] [main-gate.jsonl]   Exit 0 inside the budget (or no data), 1 over it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Seconds of real work (queue time excluded) a session's full check may take, and the watcher's whole run on main. */
export const FULL_CHECK_BUDGET_SECONDS = 300;
export const MAIN_SUITE_BUDGET_SECONDS = 600;
const SAMPLE = 10;

type Run = { scope?: string; run_kind?: string; seconds?: number; lock_wait_seconds?: number; exit?: number };
type MainRun = { result?: string; seconds?: number };

export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* a torn last line is not data */ }
  }
  return out;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
}

const minutes = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`);

/** The status line and whether either number is over its budget. Only finished, passing runs count: a red run stops early. */
export function speedLine(runs: Run[], mainRuns: MainRun[]): { line: string; over: boolean } {
  const full = runs.filter((r) => r.scope === "full" && r.exit === 0 && typeof r.seconds === "number" && r.seconds > 60)
    .map((r) => (r.seconds as number) - (r.lock_wait_seconds ?? 0)).slice(-SAMPLE);
  const main = mainRuns.filter((r) => r.result === "green" && typeof r.seconds === "number").map((r) => r.seconds as number).slice(-SAMPLE);
  const fullMedian = median(full);
  const mainMedian = median(main);
  const parts: string[] = [];
  let over = false;
  const add = (name: string, value: number | null, budget: number, n: number) => {
    if (value === null) { parts.push(`${name}: no passing run yet`); return; }
    const isOver = value > budget;
    over ||= isOver;
    parts.push(`${name} ${minutes(value)} (median of last ${n}, budget ${minutes(budget)})${isOver ? " OVER BUDGET" : ""}`);
  };
  add("full check", fullMedian, FULL_CHECK_BUDGET_SECONDS, full.length);
  add("main suite", mainMedian, MAIN_SUITE_BUDGET_SECONDS, main.length);
  return { line: `check speed: ${parts.join("; ")}${over ? ". Fix: find the slow stage in data-scratch/gate-stats/runs.jsonl, then speed it up or move the file to the slow lane." : ""}`, over };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..", "data-scratch", "gate-stats");
  const { line, over } = speedLine(readJsonl<Run>(process.argv[2] ?? join(root, "runs.jsonl")), readJsonl<MainRun>(process.argv[3] ?? join(root, "main-gate.jsonl")));
  console.log(line);
  process.exit(over ? 1 : 0);
}
