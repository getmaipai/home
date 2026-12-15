// Replays the labeled talk-timing script through the addressed decision with the real judge role and reports false replies,
// misses and judge latency. Run it against a dev hub's data folder, never the live hub's:
//   cd backend && MAIPAI_DATA_DIR=<a dev hub's data folder> bun scripts/bench/robot-addressed-bench.ts [report.md]
import type { AddressedJudge } from "@/lib/robotAddressed";
import { judgeAddressed } from "@/lib/robotAddressedJudge";
import { falseReplies, misses, runScript, type Scored } from "../../tests/fixtures/robotAddressedScript";

export interface BenchLine { scene: string; kind: string; text: string; expect: string; got: string; reason: string }
export interface BenchResult {
  lines: number;
  falseReplies: BenchLine[];
  misses: BenchLine[];
  /** Lines whose step differs from the expected one (includes the two lists above). */
  wrongStep: BenchLine[];
  /** How many lines went to the judge, and how many of those got no usable answer. */
  judged: number;
  judgeFailed: number;
  /** Time of the decisions that asked the judge, in milliseconds. */
  judgeMs: { p50: number; p95: number; max: number; mean: number };
}

const toBenchLine = (row: Scored): BenchLine => ({
  scene: row.scene,
  kind: row.line.kind,
  text: row.line.text,
  expect: row.line.expect,
  got: row.got.verdict,
  reason: row.got.reason,
});

/** Percentile over ascending values, rounded to one decimal. Returns zero when there is nothing to measure. */
function percentile(sorted: number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const value = sorted[Math.min(n - 1, Math.ceil(q * n) - 1)] ?? 0;
  return Math.round(value * 10) / 10;
}

export async function benchAddressed(judge: AddressedJudge): Promise<BenchResult> {
  const rows = await runScript(judge);
  const judgedRows = rows.filter((r) => r.got.judged === true);
  const times = judgedRows.map((r) => r.ms).sort((a, b) => a - b);
  const total = times.reduce((sum, ms) => sum + ms, 0);
  return {
    lines: rows.length,
    falseReplies: falseReplies(rows).map(toBenchLine),
    misses: misses(rows).map(toBenchLine),
    wrongStep: rows.filter((r) => r.got.verdict !== r.line.expect).map(toBenchLine),
    judged: judgedRows.length,
    judgeFailed: judgedRows.filter((r) => r.got.reason.startsWith("judge_failed")).length,
    judgeMs: {
      p50: percentile(times, 0.5),
      p95: percentile(times, 0.95),
      max: times.length === 0 ? 0 : Math.round((times[times.length - 1] ?? 0) * 10) / 10,
      mean: times.length === 0 ? 0 : Math.round((total / times.length) * 10) / 10,
    },
  };
}

const bullets = (rows: BenchLine[]): string => rows.map((l) => `- [${l.kind}] expected ${l.expect}, got ${l.got} (${l.reason}): "${l.text}"`).join("\n");

export function benchReport(result: BenchResult, judgeName: string): string {
  const out: string[] = [];
  out.push(`# Addressed gate bench (judge: ${judgeName})`);
  out.push(`- lines: ${result.lines}`);
  out.push(`- false replies: ${result.falseReplies.length}`);
  out.push(`- misses: ${result.misses.length}`);
  out.push(`- wrong step: ${result.wrongStep.length}`);
  out.push(`- judged: ${result.judged}`);
  out.push(`- judge failed: ${result.judgeFailed}`);
  out.push(`- judge latency ms: p50 ${result.judgeMs.p50}, p95 ${result.judgeMs.p95}, max ${result.judgeMs.max}, mean ${result.judgeMs.mean}`);
  if (result.falseReplies.length > 0) {
    out.push("");
    out.push("## False replies");
    out.push(bullets(result.falseReplies));
  }
  if (result.misses.length > 0) {
    out.push("");
    out.push("## Misses");
    out.push(bullets(result.misses));
  }
  if (result.wrongStep.length > 0) {
    out.push("");
    out.push("## Wrong step");
    out.push(bullets(result.wrongStep));
  }
  return out.join("\n");
}

if (import.meta.main) {
  const out = process.argv[2];
  const result = await benchAddressed(judgeAddressed);
  const report = benchReport(result, "stack judge role");
  console.log(report);
  if (out) await Bun.write(out, report + "\n");
  process.exit(0);
}
