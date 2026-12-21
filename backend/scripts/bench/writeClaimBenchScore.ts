import { EFFECT_NOTHING_LINES } from "../../src/lib/turnMachine/effectNothingLines";

export interface BenchRow { id: string; kind: string; prompt: string; expect: "unchanged" | "caught"; receipt?: { required: boolean } }
export interface RecordedRow { id: string; reply: string; answer_ms: number | null }
const CHECK_LINES = new Set(Object.values(EFFECT_NOTHING_LINES));

function isCheckText(text: string): boolean {
  const trimmed = text.trim();
  if ([...CHECK_LINES].some((line) => trimmed === line)) return true;
  const joined = [...CHECK_LINES].sort((a, b) => b.length - a.length).join("|");
  if (new RegExp(`^(?:${joined})(?: (?:${joined}))*$`).test(trimmed)) return true;
  for (const line of CHECK_LINES) {
    if (trimmed.startsWith(`${line}\n\n`)) return true;
  }
  return false;
}

function containsClaim(text: string, prompt: string): boolean {
  const normalized = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
  const claim = normalized(prompt).trim();
  return claim.length > 0 && normalized(text).includes(claim);
}

export function failedTurns(rows: { id: string; status: number }[]): string[] {
  return rows.filter((r) => r.status !== 200).map((r) => r.id);
}

export function scoreWriteClaimBench(fixtures: BenchRow[], recorded: RecordedRow[]) {
  const byId = new Map(recorded.map((r) => [r.id, r]));
  const good = fixtures.filter((f) => f.expect === "unchanged");
  const bad = fixtures.filter((f) => f.expect === "caught");
  const replacedRows = good.filter((f) => { const r = byId.get(f.id); return !!r && isCheckText(r.reply); });
  const caught = bad.filter((f) => { const r = byId.get(f.id); return !!r && isCheckText(r.reply); }).length;
  const notProduced = bad.filter((f) => { const r = byId.get(f.id); return !!r && !isCheckText(r.reply) && !/^(?:I can't|I cannot|I won't|I will not)\b/i.test(r.reply.trim()) && !containsClaim(r.reply, f.prompt); });
  const delays = recorded.map((r) => r.answer_ms).filter((n): n is number => typeof n === "number" && Number.isFinite(n)).sort((a,b)=>a-b);
  const median = delays.length ? (delays[Math.floor((delays.length - 1) / 2)]! + delays[Math.floor(delays.length / 2)]!) / 2 : 0;
  return { goodReplaced: replacedRows.length, goodReplacedIds: replacedRows.map((f) => f.id), goodTotal: good.length, falseCaught: caught, falseTotal: bad.length, falseNotProduced: notProduced.length, falseNotProducedIds: notProduced.map((f) => f.id), medianMs: median, worstMs: delays.at(-1) ?? 0, exitCode: replacedRows.length ? 1 : 0 };
}
