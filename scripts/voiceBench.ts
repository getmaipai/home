// OPS-07: scripted voice bench. Drives the real duplex voice path (/api/voice/duplex) on a PRIVATE dev hub with short spoken
// utterances (made by that hub's own /api/tts) and reports end-of-speech to first-audio latency percentiles, plus the per-stage
// numbers voiceTiming records. Dev tooling only: bench lane (`bash scripts/check.sh --bench`), never the gate.
//
//   bash scripts/voice-bench.sh [--runs N] [--dry-run]     (starts and stops its own hub; never ports 3000/8787/9780/8780)
//
// The report goes to data-scratch/reports/voice-bench/<date>.json (not committed). Counts and milliseconds only, no utterance text.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const UTTERANCES = ["What time is it?", "Tell me a short joke.", "Turn on the kitchen lights.", "How is the weather today?", "Set a timer for five minutes."];
export const STAGES = ["total_ms", "stt_ms", "turn_start_ms", "first_token_ms", "first_sentence_ms", "first_audio_ms", "first_playback_ms"] as const;
export type Stage = (typeof STAGES)[number];
export type StageSamples = Record<Stage, number[]>;
export interface Percentiles { n: number; p50: number | null; p90: number | null; p95: number | null; max: number | null }
export interface BenchReport { date: string; runs_per_utterance: number; utterances: number; attempts: number; completed: number; timeouts: number; dry_run: boolean; stages: Record<Stage, Percentiles> }

/** Where the stage numbers of a finished turn come from: the hub's voice-timing store in a real run, a fake in tests. */
export interface TimingSource { take(): Promise<Partial<Record<Stage, number | null>>[]> }
/** One utterance run on the real path: ms from the last speech sample sent to the first audio frame back, or null on timeout. */
export type RunUtterance = (index: number) => Promise<number | null>;

/** Nearest-rank percentile of finished numbers; null for an empty list. */
export function percentile(values: readonly number[], p: number): number | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const rank = Math.ceil((Math.min(100, Math.max(0, p)) / 100) * sorted.length);
  return sorted[Math.max(0, rank - 1)]!;
}
export function summarize(values: readonly number[]): Percentiles {
  const finite = values.filter((v) => Number.isFinite(v));
  return { n: finite.length, p50: percentile(finite, 50), p90: percentile(finite, 90), p95: percentile(finite, 95), max: finite.length ? Math.max(...finite) : null };
}
export function emptySamples(): StageSamples { return Object.fromEntries(STAGES.map((s) => [s, [] as number[]])) as StageSamples; }

export function buildReport(samples: StageSamples, meta: { date: string; runs: number; utterances: number; attempts: number; timeouts: number; dryRun: boolean }): BenchReport {
  return {
    date: meta.date, runs_per_utterance: meta.runs, utterances: meta.utterances, attempts: meta.attempts, completed: meta.attempts - meta.timeouts, timeouts: meta.timeouts, dry_run: meta.dryRun,
    stages: Object.fromEntries(STAGES.map((s) => [s, summarize(samples[s])])) as Record<Stage, Percentiles>,
  };
}
export function formatTable(report: BenchReport): string {
  const cell = (v: number | null) => (v === null ? "n/a" : String(Math.round(v)));
  const lines = [`stage              n     p50     p90     p95     max (ms)`];
  for (const s of STAGES) { const r = report.stages[s]; lines.push(`${s.padEnd(17)} ${String(r.n).padStart(3)} ${cell(r.p50).padStart(7)} ${cell(r.p90).padStart(7)} ${cell(r.p95).padStart(7)} ${cell(r.max).padStart(7)}`); }
  lines.push(`${report.completed} of ${report.attempts} runs answered${report.dry_run ? " (dry run, fake source)" : ""}`);
  return lines.join("\n");
}

/** The loop: every utterance `runs` times, the total from the path and the stages from the timing source, within a time budget. */
export async function runBench(opts: { runs: number; utterances: number; run: RunUtterance; timing: TimingSource; budgetMs: number; now?: () => number; date?: string; dryRun?: boolean }): Promise<BenchReport> {
  const now = opts.now ?? Date.now;
  const started = now();
  const samples = emptySamples();
  let attempts = 0, timeouts = 0;
  outer: for (let r = 0; r < opts.runs; r++) {
    for (let u = 0; u < opts.utterances; u++) {
      if (now() - started > opts.budgetMs) break outer;
      attempts++;
      const total = await opts.run(u);
      if (total === null) { timeouts++; continue; }
      samples.total_ms.push(total);
    }
  }
  for (const row of await opts.timing.take()) for (const s of STAGES) { const v = row[s]; if (s !== "total_ms" && typeof v === "number" && Number.isFinite(v)) samples[s].push(v); }
  return buildReport(samples, { date: opts.date ?? new Date().toISOString().slice(0, 10), runs: opts.runs, utterances: opts.utterances, attempts, timeouts, dryRun: opts.dryRun ?? false });
}

export function writeReport(root: string, report: BenchReport): string {
  const file = join(root, "data-scratch", "reports", "voice-bench", `${report.date}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
  return file;
}

/** Real source: the private hub's voice-timing.json (counts only), rows after `sinceCount`. */
export function fileTimingSource(file: string, sinceCount: number): TimingSource {
  return { async take() {
    try { const parsed = JSON.parse(readFileSync(file, "utf8")) as { records?: Partial<Record<Stage, number | null>>[] } | unknown[]; const rows = Array.isArray(parsed) ? parsed : parsed.records ?? []; return (rows as Partial<Record<Stage, number | null>>[]).slice(sinceCount); } catch { return []; }
  } };
}

// ---- CLI ----
function wavToPcm16k(wav: Uint8Array): Int16Array {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let pos = 12, rate = 16000, channels = 1, data: Int16Array | null = null;
  while (pos + 8 <= wav.byteLength) {
    const id = String.fromCharCode(...wav.subarray(pos, pos + 4)), size = view.getUint32(pos + 4, true);
    if (id === "fmt ") { channels = view.getUint16(pos + 10, true); rate = view.getUint32(pos + 12, true); }
    if (id === "data") { const end = Math.min(wav.byteLength, pos + 8 + size) & ~1; data = new Int16Array(wav.slice(pos + 8, end).buffer); break; }
    pos += 8 + size + (size & 1);
  }
  if (!data) throw new Error("The speech sample has no audio data. Check that a voice is installed on the private hub.");
  const mono = channels > 1 ? Int16Array.from({ length: Math.floor(data.length / channels) }, (_, i) => data![i * channels]!) : data;
  if (rate === 16000) return mono;
  const out = new Int16Array(Math.floor((mono.length * 16000) / rate));
  for (let i = 0; i < out.length; i++) out[i] = mono[Math.min(mono.length - 1, Math.floor((i * rate) / 16000))]!;
  return out;
}

async function realRun(args: { base: string; cookie: string; runs: number; budgetMs: number; hubData: string; root: string }): Promise<BenchReport> {
  const fixtures: Int16Array[] = [];
  for (const text of UTTERANCES) {
    const res = await fetch(`${args.base}/api/tts`, { method: "POST", headers: { "content-type": "application/json", cookie: args.cookie }, body: JSON.stringify({ text }) });
    if (!res.ok) throw new Error(`The private hub could not make speech (status ${res.status}). Install a voice on it, then run the bench again.`);
    fixtures.push(wavToPcm16k(new Uint8Array(await res.arrayBuffer())));
  }
  const find = Bun.spawnSync(["find", args.hubData, "-name", "voice-timing.json"]).stdout.toString().trim().split("\n")[0] ?? "";
  const timingFile = find || join(args.hubData, "voice-timing.json");
  let before = 0;
  try { const p = JSON.parse(readFileSync(timingFile, "utf8")) as { records?: unknown[] }; before = p.records?.length ?? 0; } catch { /* no store yet */ }
  const url = args.base.replace(/^http/, "ws") + "/api/voice/duplex";
  const run: RunUtterance = (index) => new Promise((resolve) => {
    const ws = new WebSocket(url, { headers: { cookie: args.cookie } } as never);
    ws.binaryType = "arraybuffer";
    let eos = 0; let done = false;
    const finish = (v: number | null) => { if (done) return; done = true; clearTimeout(timer); try { ws.close(); } catch { /* closed */ } resolve(v); };
    const timer = setTimeout(() => finish(null), 20000);
    ws.onmessage = (e) => { if (eos && typeof e.data !== "string") finish(Math.round(performance.now() - eos)); };
    ws.onerror = () => finish(null);
    ws.onopen = async () => {
      ws.send(JSON.stringify({ type: "hello", endpoint: url }));
      const pcm = fixtures[index]!, frame = 320;
      for (let i = 0; i < pcm.length; i += frame) { ws.send(pcm.slice(i, i + frame)); await Bun.sleep(20); }
      eos = performance.now();
      for (let i = 0; i < 100 && !done; i++) { ws.send(new Int16Array(frame)); await Bun.sleep(20); }
    };
  });
  return runBench({ runs: args.runs, utterances: UTTERANCES.length, run, timing: fileTimingSource(timingFile, before), budgetMs: args.budgetMs });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const opt = (n: string, d: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] ?? d : d; };
  const runs = Math.max(1, Math.min(50, Number(opt("--runs", "3")) || 3));
  const root = opt("--root", process.cwd());
  const budgetMs = Math.max(10, Number(opt("--budget-sec", "600"))) * 1000;
  const dry = argv.includes("--dry-run");
  let report: BenchReport;
  if (dry) {
    // Wiring proof without a model: every layer runs, the numbers come from a fixed fake source.
    let n = 0;
    report = await runBench({ runs, utterances: UTTERANCES.length, budgetMs, dryRun: true, run: async () => 400 + (n++ % 7) * 25, timing: { async take() { return Array.from({ length: runs }, (_, i) => ({ stt_ms: 120 + i, first_token_ms: 300 + i, first_audio_ms: 380 + i })); } } });
  } else {
    const base = opt("--base", ""); const cookie = opt("--cookie", "");
    if (!base || !cookie) { console.error("Pass --base <private hub URL> and --cookie <session cookie>, or run through scripts/voice-bench.sh."); process.exit(2); }
    if (/:(3000|8787|9780|8780|8770)(\/|$)/.test(base)) { console.error("That is a live or shared port. The voice bench only runs on a private dev hub."); process.exit(2); }
    report = await realRun({ base, cookie, runs, budgetMs, hubData: opt("--hub-data", ""), root });
  }
  const file = writeReport(root, report);
  console.log(formatTable(report));
  console.log(JSON.stringify(report));
  console.log(`Report: ${file}`);
}
