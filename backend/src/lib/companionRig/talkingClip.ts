// COMP-23 talking stage, conversion: the Stack returns a face video with an opaque background. The pack plays stacked-alpha clips, so the video's
// pictures are laid over the pack's own cutout (the rest picture's alpha: the instant pack's matte) and encoded with the existing stacked-alpha
// encoder. The clip plays in the existing player; no new element. Where the matte is only partly see-through (the soft edge), the rest picture's
// own colour is kept, so the video's background never bleeds into the outline.
import sharp from "sharp";
import { findFfmpeg } from "@/lib/ffmpegPath";
import { encodeStackedAlpha } from "@/lib/companionRig/idle";
import { IDENTITY, IDLE_FPS, type Affine } from "@/lib/companionRig/instantPackFormat";
import { LipSyncError } from "@/lib/companionRig/lipSync";

export interface ComposedClip { mp4: Buffer; frames: number; transforms: Affine[] }

/** Frames of a video at `width` x `height` and `fps`, as RGB, streamed one at a time from the decoder. */
async function* decodeFrames(video: string, width: number, height: number, fps: number, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const ff = findFfmpeg();
  if (!ff) throw new Error("ffmpeg is not installed, so the talking clip cannot be made. Install the Audio and video tools in the Stack, then try again.");
  const proc = Bun.spawn([ff, "-loglevel", "error", "-i", video, "-an", "-vf", `scale=${width}:${height}:flags=lanczos,fps=${fps}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { stdout: "pipe", stderr: "pipe" });
  const size = width * height * 3;
  let held = Buffer.alloc(0), count = 0;
  const stop = () => proc.kill();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
      signal?.throwIfAborted();
      held = held.length ? Buffer.concat([held, chunk]) : Buffer.from(chunk);
      while (held.length >= size) { yield held.subarray(0, size); held = held.subarray(size); count++; }
    }
    const code = await proc.exited;
    if (code !== 0 && count === 0) throw new LipSyncError("failed");
  } finally { signal?.removeEventListener("abort", stop); proc.kill(); }
}

/**
 * The lip-synced face video laid over the pack's cutout. `rest` is the pack's rest picture (RGBA); the clip is the rest picture's size.
 * Rejects (`failed`) when the video holds no frames.
 */
export async function composeTalkingClip(input: { video: string; rest: Buffer; fps?: number; signal?: AbortSignal }): Promise<ComposedClip> {
  const fps = input.fps ?? IDLE_FPS;
  const base = await sharp(input.rest).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = base.info, pixels = width * height;
  let frames = 0;
  async function* layered(): AsyncGenerator<Buffer> {
    for await (const rgb of decodeFrames(input.video, width, height, fps, input.signal)) {
      const out = Buffer.alloc(pixels * 4);
      for (let i = 0; i < pixels; i++) {
        const a = base.data[i * 4 + 3]!, o = i * 4;
        if (a === 255) { out[o] = rgb[i * 3]!; out[o + 1] = rgb[i * 3 + 1]!; out[o + 2] = rgb[i * 3 + 2]!; }
        else { out[o] = base.data[o]!; out[o + 1] = base.data[o + 1]!; out[o + 2] = base.data[o + 2]!; }
        out[o + 3] = a;
      }
      frames++;
      yield out;
    }
  }
  const mp4 = await encodeStackedAlpha(layered(), { width, height, fps });
  if (frames === 0) throw new LipSyncError("failed");
  return { mp4, frames, transforms: Array.from({ length: frames }, () => [...IDENTITY] as Affine) };
}
