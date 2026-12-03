import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { musicAudioTools } from "./mixParts";

/** Where the movie header's "mvhd" tag sits: right after "moov" (its first child), anywhere in the file, since a file may keep "moov" at the end. Falls back to the first 64 KB for a header found without its parent. */
function mvhdAt(bytes: Uint8Array): number {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let from = 0; ;) {
    const moov = buffer.indexOf("moov", from);
    if (moov < 0) break;
    if (buffer.subarray(moov + 8, moov + 12).toString() === "mvhd") return moov + 8;
    from = moov + 4;
  }
  return buffer.subarray(0, Math.min(bytes.length, 65_536)).indexOf("mvhd");
}

/** Length in seconds of an m4a or mp4 file, read from its movie header; null when the header is missing or odd. */
export function m4aSeconds(bytes: Uint8Array): number | null {
  const at = mvhdAt(bytes);
  if (at < 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = at + 4;
  if (start + 28 > bytes.length) return null;
  const version = bytes[start]!;
  const timescale = version === 1 ? view.getUint32(start + 20) : view.getUint32(start + 12);
  const duration = version === 1 ? Number(view.getBigUint64(start + 24)) : view.getUint32(start + 16);
  return timescale > 0 && duration > 0 ? duration / timescale : null;
}

let probeForTests: ((bytes: Uint8Array) => number | null) | null = null;
/** Test seam: replaces the ffmpeg step of `audioSeconds`; null restores it. */
export function __setAudioProbeForTests(probe: ((bytes: Uint8Array) => number | null) | null): void { probeForTests = probe; }

/** Duration from `ffmpeg -i` output ("Duration: HH:MM:SS.xx"); null for "N/A", a missing line or zero. */
export function ffmpegDurationSeconds(stderr: string): number | null {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  if (!match) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function ffmpegSeconds(bytes: Uint8Array): number | null {
  const ffmpeg = musicAudioTools().ffmpeg;
  if (!ffmpeg) return null;
  const dir = mkdtempSync(join(tmpdir(), "maipai-music-probe-"));
  try {
    const file = join(dir, "audio");
    writeFileSync(file, bytes);
    const run = Bun.spawnSync([ffmpeg, "-i", file], { stdout: "ignore", stderr: "pipe", timeout: 5000 });
    return ffmpegDurationSeconds(run.stderr.toString());
  } catch { return null; } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Length in seconds of an audio file's bytes: the m4a header first, then ffmpeg (mp3 and files with an odd header); null when neither can tell. Synchronous and bounded to 5 seconds. */
export function audioSeconds(bytes: Uint8Array): number | null {
  const header = m4aSeconds(bytes);
  if (header !== null) return header;
  const probed = probeForTests ? probeForTests(bytes) : ffmpegSeconds(bytes);
  return probed !== null && Number.isFinite(probed) && probed > 0 ? probed : null;
}
