// 10b follow-up (C1): the length of an owned audio file. The m4a header first, then one ffmpeg run through the shared runner
// (semaphore, timeout, kill). This file imports m4a, mixParts and ffmpegRun; none of them import it, so there is no cycle.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFfmpeg } from "./ffmpegRun";
import { m4aSeconds } from "./m4a";
import { musicAudioTools } from "./mixParts";

const PROBE_TIMEOUT_MS = 5000;
let probeForTests: ((bytes: Uint8Array) => number | null | Promise<number | null>) | null = null;
/** Test seam: replaces the ffmpeg step of `audioSeconds`; null restores it. */
export function __setAudioProbeForTests(probe: ((bytes: Uint8Array) => number | null | Promise<number | null>) | null): void { probeForTests = probe; }

/** The last `out_time_us` of ffmpeg's `-progress` output, in seconds; null when absent or zero. */
export function progressSeconds(text: string): number | null {
  const all = [...text.matchAll(/^out_time_us=(\d+)$/gm)];
  const micro = all.length ? Number(all[all.length - 1]![1]) : NaN;
  return Number.isFinite(micro) && micro > 0 ? micro / 1_000_000 : null;
}

async function ffmpegSeconds(bytes: Uint8Array): Promise<number | null> {
  const ffmpeg = musicAudioTools().ffmpeg;
  if (!ffmpeg) return null;
  let dir: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), "maipai-music-probe-"));
    const file = join(dir, "audio");
    await writeFile(file, bytes);
    // A stream copy to the null muxer reads every packet without decoding; the progress report ends with the real length.
    const run = await runFfmpeg([ffmpeg, "-nostdin", "-nostats", "-hide_banner", "-v", "error", "-progress", "pipe:1", "-i", file, "-map", "0:a:0", "-c", "copy", "-f", "null", "-"], { timeoutMs: PROBE_TIMEOUT_MS, captureStdout: true });
    return run.ok && run.stdout ? progressSeconds(new TextDecoder().decode(run.stdout)) : null;
  } catch { return null; } finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** Length in seconds of an audio file's bytes: the m4a header first, then ffmpeg (mp3 and files with an odd header); null when neither can tell. Async and bounded to 5 seconds by the shared runner. */
export async function audioSeconds(bytes: Uint8Array): Promise<number | null> {
  const header = m4aSeconds(bytes);
  if (header !== null) return header;
  const probed = probeForTests ? await probeForTests(bytes) : await ffmpegSeconds(bytes);
  return probed !== null && Number.isFinite(probed) && probed > 0 ? probed : null;
}
