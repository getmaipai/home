// Brief 13a: the one runner for music ffmpeg (and afconvert) children. Each run has a timeout that SIGKILLs the child, at most
// MAX_CONCURRENT run at once (others wait in a FIFO queue), and only a failed `taskpolicy` wrapper is retried unwrapped.
import { atBackgroundPriority } from "@/lib/backgroundPriority";
import { m4aSeconds } from "./m4a";

export interface FfmpegRunOptions { timeoutMs: number; signal?: AbortSignal; cwd?: string; captureStdout?: boolean; wrap?: (cmd: string[]) => string[] }
export interface FfmpegRunResult { ok: boolean; code: number | null; timedOut: boolean; stdout: Uint8Array | null }

const MAX_CONCURRENT = 2;
const STDERR_LIMIT = 4096;
let active = 0;
const queue: Array<() => void> = [];

/** Take a slot; resolves false when `signal` aborts while waiting (the entry is removed from the queue). */
function acquire(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (active < MAX_CONCURRENT) { active++; return Promise.resolve(true); }
  return new Promise<boolean>((resolve) => {
    const entry = () => { signal?.removeEventListener("abort", onAbort); resolve(true); };
    const onAbort = () => { const at = queue.indexOf(entry); if (at >= 0) queue.splice(at, 1); resolve(false); };
    queue.push(entry);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
function release(): void {
  const next = queue.shift();
  if (next) next(); // the slot passes straight to the next waiter
  else active--;
}

/** Read a stream fully; keep only the first `limit` bytes (all of them when limit is null). */
async function drain(stream: ReadableStream<Uint8Array> | null | undefined, limit: number | null): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (!stream) return new Uint8Array(0);
  try {
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (limit === null) { chunks.push(value); size += value.length; }
      else if (size < limit) { const part = value.subarray(0, limit - size); chunks.push(part); size += part.length; }
    }
  } catch { /* a killed child closes its pipes; keep what was read */ }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

interface Attempt { spawnFailed: boolean; code: number | null; timedOut: boolean; stdout: Uint8Array | null; stderr: string }

async function attempt(cmd: string[], opts: FfmpegRunOptions): Promise<Attempt> {
  let child: ReturnType<typeof Bun.spawn>;
  try { child = Bun.spawn(cmd, { cwd: opts.cwd, stdout: opts.captureStdout ? "pipe" : "ignore", stderr: "pipe" }); }
  catch { return { spawnFailed: true, code: null, timedOut: false, stdout: null, stderr: "" }; }
  let timedOut = false;
  const stop = () => { try { child.kill(9); } catch { /* already gone */ } };
  const timer = setTimeout(() => { timedOut = true; stop(); }, opts.timeoutMs);
  const onAbort = () => stop();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  if (opts.signal?.aborted) stop();
  try {
    const out = opts.captureStdout ? drain(child.stdout as ReadableStream<Uint8Array>, null) : Promise.resolve(null);
    const err = drain(child.stderr as ReadableStream<Uint8Array>, STDERR_LIMIT);
    // The child is dead before this returns, so the caller can remove its temp dir.
    const code = await child.exited;
    const [stdout, stderr] = await Promise.all([out, err]);
    return { spawnFailed: false, code, timedOut, stdout, stderr: new TextDecoder().decode(stderr) };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

/** Run `command` (binary included). Never throws; a timeout, abort or failure gives `ok: false`. */
export async function runFfmpeg(command: string[], opts: FfmpegRunOptions): Promise<FfmpegRunResult> {
  const failed: FfmpegRunResult = { ok: false, code: null, timedOut: false, stdout: null };
  if (!(await acquire(opts.signal))) return failed;
  try {
    const wrapped = (opts.wrap ?? atBackgroundPriority)(command);
    const changed = wrapped.length !== command.length || wrapped.some((part, i) => part !== command[i]);
    let result = await attempt(wrapped, opts);
    // Restricted hosts can deny taskpolicy's priority change; rerun the utility itself, and only for that failure.
    const wrapperFailed = result.spawnFailed || (result.code !== 0 && !result.timedOut && result.stderr.includes("taskpolicy:"));
    if (changed && wrapperFailed && !opts.signal?.aborted) result = await attempt(command, opts);
    return { ok: !result.spawnFailed && result.code === 0, code: result.code, timedOut: result.timedOut, stdout: result.code === 0 ? result.stdout : null };
  } finally { release(); }
}

/** Audio length: the m4a movie header when it has one, else a rough guess from the byte count. */
export function estimateSeconds(bytes: Uint8Array): number { return m4aSeconds(bytes) ?? bytes.length / 16000; }

/** 30 s plus 3 s per audio second, at least 60 s, at most 15 min. */
export function ffmpegTimeoutMs(seconds: number): number {
  const ms = 30_000 + 3000 * (Number.isFinite(seconds) ? seconds : 0);
  return Math.min(900_000, Math.max(60_000, ms));
}
