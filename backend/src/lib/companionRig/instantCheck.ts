// COMP-22 safety gate, instant stage only: which pixels of the code-made pack the art check looks at, and how many.
//
// The instant pack is made by code (no model) from a picture that has already passed the source screening and the upload art check:
// every clip frame is a deterministic warp (breathing, bob, tilt, a blink, a nod) of that one picture, with the drawn mouth shapes and
// the eyelid overlay painted on. New pixels therefore appear in only three places, and those are checked in FULL:
//   1. the cutout the pack starts from (rest.webp),
//   2. each of the 8 drawn mouth shapes, as its own picture (cut out of the mouth atlas by its meta.json), and the atlas itself,
//   3. every other still in the pack (the expression pictures and masks).
// A warped clip is sampled instead of decoded in full: per DISTINCT clip file (idle1, idle2, listen and think are byte-identical and
// count once) at least 8 evenly spaced frames, always including frame 0, the last frame and the frame of the largest head
// displacement (read from the clip's own track file). Positions depend only on the clip (frame count and track), never on chance.
// Everything a model made (the quality pass, the lip-sync clip, any clip that is not this stage's own) keeps every frame through
// `dirAssets`; nothing here is used for those. The child, teen and adult checks that decide a verdict are the same function with the
// same inputs: only the number of near-duplicate frames of one warp changes.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import sharp from "sharp";
import type { FinishedAsset } from "@/lib/pictures/finishedCheck";
import { findFfmpeg } from "@/lib/ffmpegPath";
import { atBackgroundPriority } from "@/lib/backgroundPriority";

export const INSTANT_SAMPLE_FRAMES = 8;
const IMAGE_EXT = /\.(png|webp|jpe?g|avif)$/i, VIDEO_EXT = /\.(mp4|webm|mov)$/i, DATA_EXT = /\.(json|z|bin)$/i;
const FRAME_SIDE = 768;

/** The frame numbers checked for a clip of `frames` frames: `count` evenly spaced ones (first and last included) plus the one with the largest head displacement. Sorted, no repeats. */
export function sampledFrameNumbers(frames: number, displacement: readonly number[] | null, count = INSTANT_SAMPLE_FRAMES): number[] {
  if (frames <= 0) return [];
  const picks = new Set<number>(Array.from({ length: Math.min(count, frames) }, (_, k) => (count <= 1 ? 0 : Math.round((k * (frames - 1)) / (Math.min(count, frames) - 1 || 1)))));
  picks.add(0); picks.add(frames - 1);
  if (displacement && displacement.length === frames) { let best = 0; for (let i = 1; i < frames; i++) if (displacement[i]! > displacement[best]!) best = i; picks.add(best); }
  return [...picks].sort((a, b) => a - b);
}

/** How far each frame's head transform is from standing still: translation plus the departure of the scale and shear terms (in pixels and fractions alike; only the order matters). */
export function displacementOf(transforms: ReadonlyArray<readonly number[]>): number[] {
  return transforms.map((m) => Math.hypot(m[2] ?? 0, m[5] ?? 0) + Math.abs((m[0] ?? 1) - 1) * 100 + Math.abs((m[4] ?? 1) - 1) * 100 + Math.abs(m[1] ?? 0) * 100 + Math.abs(m[3] ?? 0) * 100);
}

async function run(cmd: string[]): Promise<number> {
  const child = Bun.spawn(atBackgroundPriority(cmd), { stdout: "ignore", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), 20_000);
  const code = await child.exited; clearTimeout(timer); return code;
}
/** Test seam: replaces the frame decoder (mp4 bytes, frame numbers, fps) with fake JPEG bytes. */
let decodeForTests: ((mp4: Uint8Array, numbers: number[], fps: number) => Promise<Uint8Array[] | null>) | null = null;
export function __setInstantDecodeForTests(fn: typeof decodeForTests): void { decodeForTests = fn; }

/** The named frames of a clip as JPEGs (at most 768 px a side), or null when this computer cannot decode it (the caller then fails closed). */
async function framesAt(mp4: Uint8Array, numbers: number[], fps: number): Promise<Uint8Array[] | null> {
  if (decodeForTests) return decodeForTests(mp4, numbers, fps);
  const ffmpeg = findFfmpeg(); if (!ffmpeg) return null;
  const dir = mkdtempSync(join(tmpdir(), "maipai-instant-check-"));
  try {
    const clip = join(dir, "clip.mp4"); writeFileSync(clip, mp4, { mode: 0o600 });
    const codes = await Promise.all(numbers.map((n, i) => run([ffmpeg, "-loglevel", "error", "-y", "-ss", String(n / fps), "-i", clip, "-frames:v", "1", "-vf", `scale='min(${FRAME_SIDE},iw)':-2`, "-map_metadata", "-1", join(dir, `${i}.jpg`)])));
    if (codes.some((c) => c !== 0)) return null;
    return numbers.map((_, i) => new Uint8Array(readFileSync(join(dir, `${i}.jpg`))));
  } catch { return null; } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** True only for a folder this stage's own code wrote (its build report says `instant`). Anything else, a model-made pack included, is never sampled. */
export function isOwnInstantFolder(dir: string): boolean {
  try { return (JSON.parse(readFileSync(join(dir, "build-report.json"), "utf8")) as { instant?: boolean }).instant === true; } catch { return false; }
}

const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** The mouth shapes A to H as their own pictures, cut from the first eight slots of the atlas (the layout is in mouth/calm/meta.json). */
async function mouthShapeAssets(dir: string, label: string): Promise<FinishedAsset[]> {
  const metaPath = join(dir, "mouth", "calm", "meta.json"), atlasPath = join(dir, "mouth", "calm", "atlas.webp");
  if (!existsSync(metaPath) || !existsSync(atlasPath)) return [];
  try {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { tw: number; th: number; cols: number }, atlas = sharp(atlasPath);
    return await Promise.all(Array.from({ length: 8 }, async (_, slot) => ({ label: `${label}: mouth shape ${"ABCDEFGH"[slot]}`, bytes: new Uint8Array(await atlas.clone().extract({ left: (slot % meta.cols) * meta.tw, top: Math.floor(slot / meta.cols) * meta.th, width: meta.tw, height: meta.th }).png().toBuffer()) })));
  } catch { return [{ label: `${label}: the mouth shapes (a picture the safety check cannot read)` }]; } // unreadable fails closed
}

/** What the art check looks at for the instant pack in `dir` (scope "idle": the cutout and the clips only; "all": everything). Stills in full (each distinct picture once), the 8 mouth shapes in full, and each distinct clip sampled as the header describes. An unreadable file or clip is an asset with no bytes, which fails closed. */
export async function instantAssets(dir: string, label: string, scope: "idle" | "all" = "all"): Promise<{ assets: FinishedAsset[]; files: number; sampled: Array<{ file: string; frames: number[] }> }> {
  const assets: FinishedAsset[] = [], sampled: Array<{ file: string; frames: number[] }> = []; let files = 0;
  if (!existsSync(dir)) return { assets, files, sampled };
  let entries: import("node:fs").Dirent[];
  try { entries = readdirSync(dir, { recursive: true, withFileTypes: true }); } catch { return { assets: [{ label: `${label} (a folder the safety check cannot read)` }], files: 1, sampled }; }
  const seenStill = new Set<string>(), seenClip = new Set<string>();
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) continue;
    files++;
    const path = join(entry.parentPath, entry.name), name = `${label}: ${entry.name}`;
    if (!entry.isFile()) { assets.push({ label: `${name} (a link or special file the safety check will not follow)` }); continue; }
    // scope "idle": only what the idle loop shows (the cutout and the clip frames); the other layers (expression pictures, mouth atlas, mask, the 8 mouth shapes) are the "all" scope, checked after the loop plays.
    if (scope === "idle" && IMAGE_EXT.test(entry.name) && entry.name !== "rest.webp") continue;
    if (IMAGE_EXT.test(entry.name)) {
      let bytes: Uint8Array | undefined; try { bytes = new Uint8Array(readFileSync(path)); } catch { bytes = undefined; }
      if (!bytes) { assets.push({ label: name }); continue; }
      const key = sha(bytes); if (seenStill.has(key)) continue; seenStill.add(key); assets.push({ label: name, bytes });
    } else if (VIDEO_EXT.test(entry.name)) {
      let mp4: Uint8Array | undefined; try { mp4 = new Uint8Array(readFileSync(path)); } catch { mp4 = undefined; }
      if (!mp4) { assets.push({ label: name }); continue; }
      const key = sha(mp4); if (seenClip.has(key)) continue; seenClip.add(key);
      let track: { fps?: number; frames?: number; m?: number[][] } | null = null;
      try { track = JSON.parse(readFileSync(join(dirname(path), `${basename(entry.name).replace(VIDEO_EXT, "")}.track.json`), "utf8")); } catch { track = null; }
      const frames = track?.frames ?? 0, fps = track?.fps ?? 24;
      if (!frames || frames < 1) { assets.push({ label: name }); continue; } // no way to tell which frames exist: fail closed rather than guess
      const numbers = sampledFrameNumbers(frames, track?.m ? displacementOf(track.m) : null), got = await framesAt(mp4, numbers, fps).catch(() => null);
      if (!got || got.length !== numbers.length) { assets.push({ label: name }); continue; }
      sampled.push({ file: entry.name, frames: numbers }); for (const bytes of got) assets.push({ label: name, bytes });
    } else if (!DATA_EXT.test(entry.name)) assets.push({ label: `${name} (a file type the safety check cannot read)` });
  }
  if (scope === "all") assets.push(...(await mouthShapeAssets(dir, label)));
  return { assets, files, sampled };
}
