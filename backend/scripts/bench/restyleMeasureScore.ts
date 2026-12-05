// L4b: the pure half of the restyle genre and tune measurement. Takes a plan of five Library songs and the style each is restyled to,
// scores each finished restyle with the D4/L4 scorer (backend/src/lib/music/genreCheck.ts), and writes the report table. No network here.
import { genreCheck, type GenreCheckInput } from "@/lib/music/genreCheck";

export interface MeasuredNumbers { bpm: number | null; key: string | null; srcBpm: number | null; srcKey: string | null }
export interface MeasureSample { jobId: string; style: string; strength?: number; title?: string; /** Numbers read from the audio by hand or by the Stack, when the card does not carry them. */ measured?: MeasuredNumbers }
export interface MeasurePlan { samples: MeasureSample[] }
export interface CardGenreCheck { on_genre: boolean | null; tempo_kept: boolean | null; key_kept: boolean | null; score: number | null }
export interface MeasureRow { jobId: string; style: string; onGenre: boolean | null; tempoKept: boolean | null; keyKept: boolean | null; score: number | null; line: string }

export function validatePlan(raw: unknown, opts: { allowShort?: boolean } = {}): { errors: string[] } {
  const p = raw as Partial<MeasurePlan> | null;
  if (!p || !Array.isArray(p.samples)) return { errors: ['The plan must be JSON like {"samples":[{"jobId":"...","style":"slow reggae"}]}. Fix the file and run again.'] };
  const errors: string[] = [];
  if (!opts.allowShort && p.samples.length < 5) errors.push(`The plan has ${p.samples.length} samples; the measurement needs 5 restyles from Library songs.`);
  const seen = new Set<string>();
  p.samples.forEach((s, i) => {
    if (!s || typeof s.jobId !== "string" || !s.jobId.trim()) errors.push(`Sample ${i + 1} has no jobId.`);
    else if (seen.has(s.jobId)) errors.push(`Song ${s.jobId} is listed twice; use five different songs.`);
    else seen.add(s.jobId);
    if (!s || typeof s.style !== "string" || !s.style.trim()) errors.push(`Sample ${i + 1} has no style.`);
  });
  return { errors };
}

export function scoreSample(sample: MeasureSample, card: CardGenreCheck | null): MeasureRow {
  if (sample.measured) {
    const input: GenreCheckInput = { style: sample.style, ...sample.measured };
    const r = genreCheck(input);
    return { jobId: sample.jobId, style: sample.style, onGenre: r.onGenre, tempoKept: r.tempoKept, keyKept: r.keyKept, score: r.score, line: r.line };
  }
  if (card) return { jobId: sample.jobId, style: sample.style, onGenre: card.on_genre, tempoKept: card.tempo_kept, keyKept: card.key_kept, score: card.score, line: "From the finished card." };
  return { jobId: sample.jobId, style: sample.style, onGenre: null, tempoKept: null, keyKept: null, score: null, line: "No numbers to judge." };
}

export function summarize(rows: readonly MeasureRow[]): { total: number; judged: number; onGenre: number; tempoKept: number; keyKept: number; meanScore: number | null } {
  const judged = rows.filter((r) => r.score !== null);
  return {
    total: rows.length, judged: judged.length, onGenre: rows.filter((r) => r.onGenre === true).length,
    tempoKept: rows.filter((r) => r.tempoKept === true).length, keyKept: rows.filter((r) => r.keyKept === true).length,
    meanScore: judged.length ? Math.round((judged.reduce((a, r) => a + (r.score ?? 0), 0) / judged.length) * 100) / 100 : null,
  };
}

const mark = (v: boolean | null): string => (v === null ? "n/a" : v ? "yes" : "no");
export function renderMeasureReport(rows: readonly MeasureRow[], opts: { dryRun?: boolean } = {}): string {
  const s = summarize(rows);
  const out = ["# Restyle genre and tune measurement (L4b)", ""];
  if (opts.dryRun) out.push("DRY RUN: no restyle was made; the rows below come from the plan only.", "");
  out.push("| song | style | on style | tempo kept | key kept | score |", "|---|---|---|---|---|---|");
  for (const r of rows) out.push(`| ${r.jobId} | ${r.style} | ${mark(r.onGenre)} | ${mark(r.tempoKept)} | ${mark(r.keyKept)} | ${r.score ?? "not judged"} |`);
  out.push("", `${s.judged} of ${s.total} judged; on style ${s.onGenre}, tempo kept ${s.tempoKept}, key kept ${s.keyKept}; mean score ${s.meanScore ?? "n/a"}.`);
  if (s.judged < s.total) out.push(`${s.total - s.judged} sample(s) not judged (no tempo or key numbers came back).`);
  return out.join("\n") + "\n";
}
