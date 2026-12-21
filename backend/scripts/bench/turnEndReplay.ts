import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SttSession, decodeWav, stackEndpointer, type Endpointer, type SttSessionConfig, type SttSessionEvent } from "@/lib/sttSession";

export interface ReplayClip {
  name: string;
  samples: Float32Array;
  sampleRate: number;
  trueEndMs: number;
  endpointerComplete?: boolean;
  /** Stands in for the Stack's Smart Turn (tests). */
  endpointer?: Endpointer;
  /** Stands in for speech-to-text (tests). A real recording is transcribed, because a finished sentence changes when a turn ends. */
  transcribe?: SttSessionConfig["transcribe"];
}
export interface ReplayResult {
  silenceFalseCutRate: number;
  smartFalseCutRate: number;
  smartMedianWaitMs: number;
  verdict: "PASS" | "FAIL";
}

const TRAILING_SILENCE_S = 3;
const TRANSCRIBE_LIMIT_MS = 30_000;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

class ReplayClock {
  nowMs = 1;
  private nextId = 1;
  private tasks = new Map<number, { at: number; run: () => void }>();
  setTimeout = (run: () => void, delay: number): ReturnType<typeof setTimeout> => {
    const id = this.nextId++;
    this.tasks.set(id, { at: this.nowMs + delay, run });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  clearTimeout = (raw: ReturnType<typeof setTimeout>): void => { this.tasks.delete(raw as unknown as number); };
  advance(ms: number): void {
    this.nowMs += ms;
    for (const [id, task] of [...this.tasks]) if (task.at <= this.nowMs) { this.tasks.delete(id); task.run(); }
  }
}

async function runClip(clip: ReplayClip, smartTurn: boolean): Promise<number | null> {
  const clock = new ReplayClock();
  const events: SttSessionEvent[] = [];
  let finalAt: number | null = null;
  // A sidecar may fix the answer (the tests do); a real recording asks the Stack's Smart Turn, as the speech socket does.
  const fixed = clip.endpointerComplete;
  const endpointer: Endpointer = clip.endpointer ?? (fixed === undefined ? stackEndpointer : { isComplete: async () => fixed });
  const cfg: SttSessionConfig = {
    sampleRate: clip.sampleRate,
    silenceTimeoutS: smartTurn ? 0.4 : 0.75,
    partialIntervalS: 20,
    ...(clip.transcribe ? { transcribe: clip.transcribe } : {}),
    disableSilero: true,
    ...(smartTurn ? { endpointing: { endpointer, holdS: 0.8 } } : {}),
    timers: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  };
  const session = new SttSession(cfg, (event) => { events.push(event); if (event.t === "final") finalAt = clock.nowMs; }, () => clock.nowMs);
  const frameSize = Math.max(1, Math.round(clip.sampleRate * 0.1));
  // A recording may stop with its last word: the room's silence after it is what ends a turn.
  const heard = new Float32Array(clip.samples.length + TRAILING_SILENCE_S * clip.sampleRate);
  heard.set(clip.samples);
  for (let offset = 0; offset < heard.length && finalAt === null; offset += frameSize) {
    session.pushPcm(heard.slice(offset, Math.min(offset + frameSize, heard.length)));
    await session.drained();
    clock.advance(100);
    await tick();
    if (session.ending) break;
  }
  // A finalization may await the transcript path; allow the queued session work to settle.
  await session.drained();
  // The simulated clock stops when the turn is judged over; the real time the text then takes is added below.
  const judged = performance.now();
  while (session.ending && finalAt === null && performance.now() - judged < TRANSCRIBE_LIMIT_MS) await tick();
  const textMs = performance.now() - judged;
  session.close();
  const final = events.find((event) => event.t === "final");
  return final && finalAt !== null ? finalAt + textMs - clip.trueEndMs : null;
}

export async function replayClips(clips: ReplayClip[]): Promise<ReplayResult> {
  if (clips.length === 0) throw new Error("No WAV clips found");
  const silence = await Promise.all(clips.map((clip) => runClip(clip, false)));
  const smart = await Promise.all(clips.map((clip) => runClip(clip, true)));
  const rate = (waits: Array<number | null>) => waits.filter((wait) => wait === null || wait < 0).length / waits.length;
  const waits = smart.filter((wait): wait is number => wait !== null && wait >= 0).sort((a, b) => a - b);
  const median = waits.length ? waits.length % 2 ? waits[(waits.length - 1) / 2]! : (waits[waits.length / 2 - 1]! + waits[waits.length / 2]!) / 2 : Infinity;
  const silenceFalseCutRate = rate(silence);
  const smartFalseCutRate = rate(smart);
  return {
    silenceFalseCutRate,
    smartFalseCutRate,
    smartMedianWaitMs: median,
    verdict: smartFalseCutRate <= 0.1 && smartFalseCutRate <= silenceFalseCutRate / 2 && median <= 700 ? "PASS" : "FAIL",
  };
}

export async function loadReplayClips(folder: string): Promise<ReplayClip[]> {
  const names = await readdir(folder);
  const clips: ReplayClip[] = [];
  for (const name of names.filter((item) => item.toLowerCase().endsWith(".wav")).sort()) {
    const sidecar = JSON.parse(await readFile(join(folder, `${name.slice(0, -4)}.json`), "utf8")) as { trueEndMs?: number; true_end_ms?: number; endpointerComplete?: boolean };
    const decoded = decodeWav(new Uint8Array(await readFile(join(folder, name))));
    const trueEndMs = sidecar.trueEndMs ?? sidecar.true_end_ms;
    if (typeof trueEndMs !== "number" || !Number.isFinite(trueEndMs) || trueEndMs < 0) throw new Error(`${name}: sidecar needs trueEndMs`);
    clips.push({ name, ...decoded, trueEndMs, endpointerComplete: sidecar.endpointerComplete });
  }
  return clips;
}

export function formatResult(result: ReplayResult): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  return `Silence-only false-cut rate: ${pct(result.silenceFalseCutRate)}\nSmart Turn false-cut rate: ${pct(result.smartFalseCutRate)}\nSmart Turn median wait: ${Number.isFinite(result.smartMedianWaitMs) ? `${result.smartMedianWaitMs.toFixed(0)} ms` : "n/a"}\nVerdict: ${result.verdict}`;
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) throw new Error("Usage: bun run scripts/bench/turnEndReplay.ts <wav-folder>");
  const result = await replayClips(await loadReplayClips(folder));
  console.log(formatResult(result));
}
