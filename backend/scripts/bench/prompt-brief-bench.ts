// PROMPT-BRIEF-EVAL-2026-12-03: replay the 42-case media brief dataset through briefFor, score named invariants and quality checks,
// and save one machine-readable result set for comparison across model changes. Recorded replay is deterministic and uses no network.
// Live mode calls the household model through briefFor's default path. Run it only when the Stack must be quiet; it never reads or prints keys.
// From backend/: bun run scripts/bench/prompt-brief-bench.ts --model recorded|live [--only id,id] [--compare results.json] [--out file]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { compareRuns, releaseOk, runEval, type EvalOutput } from "./promptBriefEval";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const model = (arg("--model") ?? "recorded") as "recorded" | "live";
if (model !== "recorded" && model !== "live") throw new Error("Set --model to recorded or live.");
const out = process.env.MAIPAI_PROMPT_BENCH_OUT ?? arg("--out") ?? "../data-scratch/prompt-brief-bench/results.json";
if (model === "live") console.log("Live prompt brief run: confirm the Stack is quiet before continuing.");
const run = await runEval({ model, ...(arg("--only") ? { cases: arg("--only")!.split(",").map((x) => x.trim()).filter(Boolean) } : {}) });
mkdirSync(dirname(resolve(out)), { recursive: true });
writeFileSync(resolve(out), JSON.stringify({ model, date: new Date().toISOString(), ...run }, null, 2));
console.log(`Invariant: ${run.summary.invariant.passed}/${run.summary.invariant.total}`);
console.log(`Quality: ${run.summary.quality.passed}/${run.summary.quality.total}`);
for (const row of run.results) for (const check of row.checks) if (!check.pass && !check.skipped) console.log(`${row.id} ${check.id}: ${check.detail}`);
if (arg("--compare")) {
  const previous = JSON.parse(readFileSync(arg("--compare")!, "utf8")) as EvalOutput;
  console.log("Compare:", JSON.stringify(compareRuns(previous, run), null, 2));
}
console.log(releaseOk(run.summary) ? "RELEASE OK" : "RELEASE BLOCKED");
