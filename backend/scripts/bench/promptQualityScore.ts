// PROMPT-QUALITY-BENCH (brief P5): the rubric for thin prompts in the three Create modes. Pure; the bench feeds it what the pipeline produced.
// Songs: instrumental decided right, lyrics present, language, line count within 20 percent of the length, a real title, a caption with genre,
// mood and an instrument. Sounds: an environment and a count. Speech: the tags the voice can do are placed, the words it cannot do are reported.
export type Mode = "song" | "sound" | "speech";

export interface SongExpect { instrumental: boolean; language?: string }
export interface SpeechExpect { tags: string[]; note: boolean }
export type PromptRow =
  | { id: string; mode: "song"; prompt: string; expect: SongExpect; canned: { description: string; instrumental?: boolean; language?: string; title: string; caption: string } }
  | { id: string; mode: "sound"; prompt: string; expect: Record<string, never>; canned: { description: string } }
  | { id: string; mode: "speech"; prompt: string; expect: SpeechExpect; canned: { script: string; delivery: string; voice: "fish" | "chatterbox" } };

export type Output =
  | { mode: "song"; title: string; caption: string; lyrics: string; instrumental: boolean; language: string; seconds: number }
  | { mode: "sound"; prompt: string; kind: "event" | "ambience" }
  | { mode: "speech"; tags: string[]; unmatched: string[] };

export interface Check { name: string; pass: boolean }
export interface RowResult { id: string; mode: Mode; checks: Check[] }

const isTag = (row: string) => /^\[[^\]]*\]$/.test(row.trim());
const sungLines = (lyrics: string) => lyrics.split("\n").map((row) => row.trim()).filter((row) => row && !isTag(row));
/** The writer's own target (lyricsWriter.ts lineTarget): 6 s a line plus 10 s. Copied so this file stays pure. */
const lineTarget = (seconds: number) => Math.max(4, Math.round((seconds - 10) / 6));

const GENRE = /\b(pop|rock|folk|indie|jazz|blues|country|hip.?hop|rap|r&b|soul|funk|electronic|edm|house|techno|lo-?fi|ambient|classical|cinematic|orchestral|reggae|latin|salsa|bachata|cumbia|ballad|metal|punk|disco|synth|acoustic|trap|bossa nova|chanson|neoclassical|swing|children'?s|lullaby)\b/i;
const MOOD = /\b(sad|happy|upbeat|mellow|melancholic|melancholy|dreamy|calm|relaxed|chill|warm|nostalgic|hopeful|joyful|energetic|playful|dark|moody|romantic|tender|gentle|bittersweet|uplifting|cheerful|peaceful|soothing|dramatic|tense|angry|fun|bright|cozy|lively|wistful|sorrowful)\b/i;
const INSTRUMENT = /\b(guitar|piano|drums?|bass|synth\w*|strings?|violin|cello|flute|saxophone|sax|trumpet|organ|keys|keyboard|ukulele|banjo|harp|percussion|brass|accordion|harmonica|pads?|beats?|horns?|orchestra|vocals?)\b/i;
const ENVIRONMENT = /\b(indoors?|outdoors?|in an? [a-z]+|on an? [a-z ]+|room|street|forest|kitchen|backyard|beach|field|house|roof|cafe|city|hall|woods|space)\b/i;
const COUNT = /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|single|couple)\b/i;

function song(row: Extract<PromptRow, { mode: "song" }>, out: Extract<Output, { mode: "song" }>): Check[] {
  const lines = sungLines(out.lyrics).length;
  const target = lineTarget(out.seconds);
  const lyricsOk = out.instrumental ? out.lyrics.trim() === "[Instrumental]" : lines > 0;
  const lineOk = out.instrumental || (lines >= Math.ceil(target * 0.8) && lines <= Math.floor(target * 1.2));
  const wanted = row.expect.language;
  const title = out.title.trim().toLowerCase();
  return [
    { name: "instrumental correct", pass: out.instrumental === row.expect.instrumental },
    { name: "lyrics present", pass: lyricsOk },
    { name: "language matches", pass: !wanted || out.instrumental || out.language.split("-")[0]!.toLowerCase() === wanted.toLowerCase() },
    { name: "line count fits length", pass: lineOk },
    { name: "title is not New Song", pass: title.length > 0 && title !== "new song" },
    { name: "caption has genre, mood and instrument", pass: GENRE.test(out.caption) && MOOD.test(out.caption) && INSTRUMENT.test(out.caption) },
  ];
}

function sound(out: Extract<Output, { mode: "sound" }>): Check[] {
  return [
    { name: "sound has environment", pass: ENVIRONMENT.test(out.prompt) },
    // A steady ambience (rain, wind) has no count; an event does.
    { name: "sound has count", pass: out.kind === "ambience" || COUNT.test(out.prompt) },
  ];
}

function speech(row: Extract<PromptRow, { mode: "speech" }>, out: Extract<Output, { mode: "speech" }>): Check[] {
  const want = [...row.expect.tags].sort().join("|");
  return [
    { name: "tags match the delivery", pass: [...out.tags].sort().join("|") === want },
    { name: "unsupported words are reported", pass: (out.unmatched.length > 0) === row.expect.note },
  ];
}

export function scoreRow(row: PromptRow, out: Output): RowResult {
  if (row.mode !== out.mode) throw new Error(`row ${row.id} is a ${row.mode} row but got a ${out.mode} output`);
  const checks = row.mode === "song" ? song(row, out as Extract<Output, { mode: "song" }>) : row.mode === "sound" ? sound(out as Extract<Output, { mode: "sound" }>) : speech(row, out as Extract<Output, { mode: "speech" }>);
  return { id: row.id, mode: row.mode, checks };
}

export interface ModeSummary { rows: number; passed: number; byCheck: Record<string, number> }
export function summarize(results: readonly RowResult[]): Record<Mode, ModeSummary> {
  const out = {} as Record<Mode, ModeSummary>;
  for (const mode of ["song", "sound", "speech"] as Mode[]) {
    const rows = results.filter((r) => r.mode === mode);
    const names = [...new Set(rows.flatMap((r) => r.checks.map((c) => c.name)))];
    out[mode] = {
      rows: rows.length,
      passed: rows.filter((r) => r.checks.every((c) => c.pass)).length,
      byCheck: Object.fromEntries(names.map((name) => [name, rows.filter((r) => r.checks.find((c) => c.name === name)?.pass).length / rows.length])),
    };
  }
  return out;
}

export function renderReport(results: readonly RowResult[]): string {
  const summary = summarize(results);
  const lines: string[] = [];
  for (const mode of ["song", "sound", "speech"] as Mode[]) {
    const s = summary[mode];
    if (!s.rows) continue;
    lines.push(`${mode}: ${s.passed}/${s.rows} rows pass`);
    for (const [name, rate] of Object.entries(s.byCheck)) lines.push(`  ${name}: ${(rate * 100).toFixed(0)}%`);
  }
  for (const r of results) { const bad = r.checks.filter((c) => !c.pass).map((c) => c.name); if (bad.length) lines.push(`${r.id}: ${bad.join(", ")}`); }
  return lines.join("\n");
}
