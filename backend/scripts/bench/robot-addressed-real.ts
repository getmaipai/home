// Talk timing: replays the labeled scripts and the harder scenes through the addressed decision with the Stack's real judge role and with
// the recorded judge, and reports latency apart for first-line and follow-up calls, the lines with the expected step, and every line where
// the real judge changes the step. Needs a Stack on this computer; it never starts one. Run it against a scratch data folder, never the live hub's:
//   cd backend && MAIPAI_DATA_DIR=<scratch folder> OUT=<result.json> bun scripts/bench/robot-addressed-real.ts   (STACK_URL defaults to http://127.0.0.1:8770)
import { setHouseholdSettingValue } from "@/lib/settings";
import { judgeAddressed } from "@/lib/robotAddressedJudge";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { runScript, SCRIPT, EVIDENCE_SCRIPT, falseReplies, misses } from "../../tests/fixtures/robotAddressedScript";
import { SCENES } from "../../tests/fixtures/robotAddressedScenes";
console.log(JSON.stringify(setHouseholdSettingValue("engines.stack.url", process.env.STACK_URL ?? "http://127.0.0.1:8770")).slice(0,200));
const calls: { text: string; follow: boolean; ms: number; ok: boolean; r: unknown }[] = [];
const real: AddressedJudge = async (ctx) => { const t = performance.now(); const r = await judgeAddressed(ctx); calls.push({ text: ctx.text, follow: ctx.inFollowUp === true, ms: performance.now() - t, ok: r !== null, r }); return r; };
const lines = [...SCRIPT, ...EVIDENCE_SCRIPT, ...SCENES].flatMap((s) => s.lines);
const rec = new Map(lines.filter((l) => l.judge).map((l) => [l.text, l.judge!]));
const recorded: AddressedJudge = async (ctx) => rec.get(ctx.text) ?? null;
const out: any = {};
for (const [name, script] of [["script", SCRIPT], ["evidence", EVIDENCE_SCRIPT], ["scenes", SCENES]] as const) {
  calls.length = 0;
  const realRows = await runScript(real, script);
  const recRows = await runScript(recorded, script);
  const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!) : 0; };
  const stat = (c: typeof calls) => ({ n: c.length, failed: c.filter((x) => !x.ok).length, p50: q(c.map((x) => x.ms), .5), p95: q(c.map((x) => x.ms), .95), max: Math.round(Math.max(0, ...c.map((x) => x.ms))) });
  const right = realRows.filter((r, i) => r.got.verdict === r.line.expect).length;
  const recRight = recRows.filter((r) => r.got.verdict === r.line.expect).length;
  const diffs = realRows.map((r, i) => ({ r, c: recRows[i]! })).filter(({ r, c }) => r.got.verdict !== c.got.verdict).map(({ r, c }) => `[${r.line.kind}] exp ${r.line.expect} real ${r.got.verdict}(${r.got.reason}) rec ${c.got.verdict} :: ${r.line.text}`);
  out[name] = { lines: realRows.length, right, recRight, first: stat(calls.filter((c) => !c.follow)), follow: stat(calls.filter((c) => c.follow)), falseReplies: falseReplies(realRows).map((r) => r.line.text), misses: misses(realRows).map((r) => `${r.line.text} -> ${r.got.verdict}(${r.got.reason})`), diffs };
  out[name + "Calls"] = calls.map((c) => `${c.follow ? "F" : "1"} ${Math.round(c.ms)}ms ${c.ok ? JSON.stringify(c.r) : "FAILED"} :: ${c.text}`);
}
await Bun.write(process.env.OUT!, JSON.stringify(out, null, 1));
console.log(JSON.stringify(Object.fromEntries(["script", "evidence", "scenes"].map((k) => [k, { ...out[k], diffs: undefined }])), null, 1));
process.exit(0);
