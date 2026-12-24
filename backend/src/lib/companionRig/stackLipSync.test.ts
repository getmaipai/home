import { afterEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "@/lib/ffmpegPath";
import { LipSyncError, lipSyncCodeOf, lipSyncLine, type LipSyncCode, type LipSyncInput } from "@/lib/companionRig/lipSync";
import { StackError } from "@/lib/stack/errors";
import { TALKING_HEAD_MOTION, TALKING_HEAD_WAIT_MS, __resetStackLipSyncForTests, stackLipSyncProvider, type TalkingHeadApi, type TalkingHeadJob } from "@/lib/companionRig/stackLipSync";
import { composeTalkingClip } from "@/lib/companionRig/talkingClip";
import { toTalkingWav, wavSeconds } from "@/lib/companionRig/talkingSample";

const roots: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "maipai-lipsync-")); roots.push(d); return d; };
afterEach(() => { __resetStackLipSyncForTests(); for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true }); });

const input = (over: Partial<LipSyncInput> = {}): LipSyncInput & { seen: number[]; statuses: string[] } => {
  const seen: number[] = [], statuses: string[] = [];
  return { audience: "adult", photoConsent: true, onStatus: (st) => statuses.push(st), statuses, rest: Buffer.from("png"), audio: { wav: Buffer.from("RIFF-line"), seconds: 2 }, workDir: join(temp(), "talking-head"), frames: 72, fps: 24, onProgress: (p) => seen.push(p), seen, ...over };
};
const composed = async () => ({ mp4: Buffer.from("stacked"), frames: 30, transforms: Array.from({ length: 30 }, () => [1, 0, 0, 0, 1, 0] as [number, number, number, number, number, number]) });

const fail = (status: number, code: string) => new StackError("unexpected", `plain words for ${code}`, { status, body: JSON.stringify({ error: `plain words for ${code}`, code }) });
const identity = async (wav: Buffer) => wav;
interface Calls { started: Array<{ audience: string; headMotion: number; timeoutMs: number; image: number; audio: string }>; cancelled: string[]; jobs: number }
function fakeApi(over: Partial<TalkingHeadApi> = {}, states: TalkingHeadJob[] = []): { api: TalkingHeadApi; calls: Calls } {
  const calls: Calls = { started: [], cancelled: [], jobs: 0 };
  const api: TalkingHeadApi = {
    async start(i) { calls.started.push({ audience: i.audience, headMotion: i.headMotion, timeoutMs: i.timeoutMs, image: i.image.length, audio: Buffer.from(i.audio).toString() }); return { kind: states.length ? "running" : "done", job: "th-1" }; },
    async job() { return states[Math.min(calls.jobs++, states.length - 1)]!; },
    async clip() { return new Uint8Array([1, 2, 3]); },
    async cancel(job) { calls.cancelled.push(job); },
    ...over,
  };
  return { api, calls };
}
const provider = (api: TalkingHeadApi | undefined) => stackLipSyncProvider({ api, compose: composed, sleep: async () => undefined, toWav: identity });

describe("the Stack lip-sync adapter", () => {
  test("a finished answer: sends audience, a calm head and the converted line; the clip is composited over the cutout", async () => {
    const { api, calls } = fakeApi(); const jobs: string[] = [];
    const call = input({ onJob: (id) => jobs.push(id), audience: "minor" });
    const clip = await provider(api).makeSpeakClip(call);
    expect(calls.started).toEqual([{ audience: "minor", headMotion: TALKING_HEAD_MOTION, timeoutMs: TALKING_HEAD_WAIT_MS, image: 3, audio: "RIFF-line" }]);
    expect(TALKING_HEAD_MOTION).toBeLessThanOrEqual(0.5); expect(clip).toMatchObject({ frames: 30 }); expect(clip.transforms).toHaveLength(30); expect(jobs).toEqual(["th-1"]);
    expect(call.seen[0]).toBe(0); expect(call.seen.at(-1)).toBe(100); expect(existsSync(call.workDir!)).toBe(false);
  });

  test("a running answer is polled: percent maps onto the bar, the first-use setup shows as setting up, then working", async () => {
    const { api, calls } = fakeApi({}, [{ state: "running", status: "loading the model", percent: 10 }, { state: "running", status: "making the frames", percent: 30 }, { state: "running", status: "putting the clip together", percent: 85 }, { state: "done", status: "ready", percent: 100, result: { fps: 25 } }]);
    const call = input(); await provider(api).makeSpeakClip(call);
    expect(calls.jobs).toBe(4); expect(call.statuses.slice(0, 3)).toEqual(["working", "setting_up", "working"]);
    expect(call.seen).toContain(9); expect(call.seen).toContain(28); expect(call.seen).toContain(78); expect([...call.seen].sort((a, b) => a - b)).toEqual(call.seen); expect(call.seen.at(-1)).toBe(100);
  });

  test("no clearance means no request at all", async () => {
    const { api, calls } = fakeApi(); let sampled = 0;
    const error = await stackLipSyncProvider({ api, compose: composed, toWav: async (w) => { sampled++; return w; } }).makeSpeakClip(input({ photoConsent: false })).then(() => null, (e: unknown) => e);
    expect((error as LipSyncError).code).toBe("consent"); expect(calls.started).toHaveLength(0); expect(calls.jobs).toBe(0); expect(sampled).toBe(0);
  });

  const typed: Array<[number, string, LipSyncCode]> = [
    [422, "no_face", "no_face"], [422, "audience_required", "gate"], [422, "audience_invalid", "gate"], [422, "consent_required", "consent"],
    [422, "bad_image", "bad_picture"], [422, "image_too_small", "bad_picture"], [413, "image_too_large", "bad_picture"],
    [422, "bad_audio", "bad_audio"], [422, "audio_too_short", "bad_audio"], [422, "audio_too_long", "bad_audio"], [413, "audio_too_large", "bad_audio"],
    [429, "queue_full", "busy"], [499, "cancelled", "failed"], [500, "engine_failed", "failed"], [500, "encode_failed", "failed"], [500, "failed", "failed"],
    [503, "unsupported", "unsupported"], [503, "setup_failed", "setup_failed"], [503, "no_memory", "memory"],
  ];
  for (const [status, code, want] of typed) {
    test(`the Stack's ${status} ${code} becomes ${want} with a plain sentence and a next step`, async () => {
      const { api } = fakeApi({ async start() { throw fail(status, code); } });
      const error = await provider(api).makeSpeakClip(input()).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(LipSyncError); expect((error as LipSyncError).code).toBe(want); expect((error as LipSyncError).reasons).toEqual([lipSyncLine(want)]);
     
      if (want !== "unsupported") expect((error as LipSyncError).message).toMatch(/^Couldn't make it talk: /);
      expect((error as LipSyncError).message).toContain("The picture still idles and nods.");
    });
  }

  test("a typed refusal that arrives as the finished job's result is read first", async () => {
    const { api } = fakeApi({}, [{ state: "done", status: "ready", percent: 100, result: { rejected: { code: "no_face", message: "No face was found", status: 422 } } }]);
    expect(((await provider(api).makeSpeakClip(input()).catch((e) => e)) as LipSyncError).code).toBe("no_face");
  });

  test("a failed or cancelled job is a plain failure; a 404 is unsupported and the route is not asked again for a while", async () => {
    const failedJob = fakeApi({}, [{ state: "failed", reason: "The engine stopped." }]);
    expect(((await provider(failedJob.api).makeSpeakClip(input()).catch((e) => e)) as LipSyncError).code).toBe("failed");
    const missing = fakeApi({ async start() { throw new StackError("unexpected", "Not Found", { status: 404, body: "" }); } });
    const p = provider(missing.api); expect(await p.available()).toBe(true);
    expect(((await p.makeSpeakClip(input()).catch((e) => e)) as LipSyncError).code).toBe("unsupported"); expect(await p.available()).toBe(false);
  });

  test("with no Stack talking head the provider is not available", () => { expect(provider(undefined).available()).toBe(false); });

  test("a cancel while polling stops the Stack's job and rejects with the abort", async () => {
    const controller = new AbortController();
    const { api, calls } = fakeApi({ async job() { controller.abort(); return { state: "running", status: "making the frames", percent: 30 }; } }, [{ state: "running" }]);
    const p = stackLipSyncProvider({ api, compose: composed, toWav: identity, sleep: async (_ms, signal) => signal?.throwIfAborted() });
    await expect(p.makeSpeakClip(input({ signal: controller.signal }))).rejects.toThrow();
    expect(calls.cancelled).toEqual(["th-1"]);
  });

  test("a cancel before the request sends nothing", async () => {
    const { api, calls } = fakeApi(); const early = new AbortController(); early.abort();
    await expect(provider(api).makeSpeakClip(input({ signal: early.signal }))).rejects.toThrow(); expect(calls.started).toHaveLength(0);
  });

  test("a clip with no bytes, or no work folder, is a plain failure", async () => {
    const empty = fakeApi({ async clip() { return new Uint8Array(); } });
    expect(((await provider(empty.api).makeSpeakClip(input()).catch((e) => e)) as LipSyncError).code).toBe("failed");
    expect(((await provider(fakeApi().api).makeSpeakClip(input({ workDir: undefined as never })).catch((e) => e)) as LipSyncError).code).toBe("failed");
  });

  test("code mapping prefers the Stack's own typed code over the words", () => {
    expect(lipSyncCodeOf("queue_full", "out of memory")).toBe("busy"); expect(lipSyncCodeOf(undefined, "")).toBe("failed"); expect(lipSyncCodeOf("weird_code", "no face found")).toBe("no_face");
  });
});

describe("the sample line for the Stack", () => {
  const tone = (rate: number, channels: number, seconds: number) => {
    const ff = findFfmpeg()!, dir = temp(), out = join(dir, "in.wav");
    expect(Bun.spawnSync([ff, "-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=300:sample_rate=${rate}:duration=${seconds}`, "-ac", String(channels), "-c:a", "pcm_s16le", out]).exitCode).toBe(0);
    return readFileSync(out);
  };
  test("is converted to 16 kHz mono 16-bit WAV; a line under half a second is refused", async () => {
    if (!findFfmpeg()) return;
    const out = await toTalkingWav(tone(44_100, 2, 2));
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect([view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true)]).toEqual([1, 16_000, 16]); expect(wavSeconds(out)).toBeCloseTo(2, 1);
    expect(((await toTalkingWav(tone(16_000, 1, 0.2)).catch((e) => e)) as LipSyncError).code).toBe("bad_audio");
  });
});

describe("the sample line's length", () => {
  const wav = (seconds: number, size = 0xffffffff) => { const rate = 16_000, data = Buffer.alloc(seconds * rate * 2), h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(size, 4); h.write("WAVE", 8); h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(size, 40); return Buffer.concat([h, data]); };
  test("is read from the bytes after the header, also for a streamed file with an open size", () => {
    expect(wavSeconds(wav(2))).toBeCloseTo(2, 3); expect(wavSeconds(wav(3, 96_000))).toBeCloseTo(3, 3); expect(wavSeconds(Buffer.from("not a wav file at all, not even close to one......."))).toBeNull();
  });
});

describe("laying the face video over the pack's cutout", () => {
  test("the clip is the cutout's size, one frame per video frame at 24 fps, and its alpha is the cutout's matte", async () => {
    const ff = findFfmpeg(); if (!ff) return;
    const dir = temp(), video = join(dir, "face.mp4");
    const made = Bun.spawnSync([ff, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=512x512:rate=25:duration=1", "-pix_fmt", "yuv420p", video]);
    expect(made.exitCode).toBe(0);
    // a round character with a see-through corner: opaque disc in the middle
    const size = 480, raw = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const d = Math.hypot(x - 240, y - 240), o = (y * size + x) * 4; raw[o] = 200; raw[o + 1] = 150; raw[o + 2] = 120; raw[o + 3] = d < 150 ? 255 : 0; }
    const rest = await sharp(raw, { raw: { width: size, height: size, channels: 4 } }).png().toBuffer();
    const clip = await composeTalkingClip({ video, rest });
    expect(clip.frames).toBeGreaterThanOrEqual(23); expect(clip.frames).toBeLessThanOrEqual(25); expect(clip.transforms).toHaveLength(clip.frames); expect(clip.transforms[0]).toEqual([1, 0, 0, 0, 1, 0]);
    // decode the first frame: the grey plane under the colour is the alpha
    const out = join(dir, "clip.mp4"), png = join(dir, "first.png"); writeFileSync(out, clip.mp4);
    expect(Bun.spawnSync([ff, "-y", "-loglevel", "error", "-i", out, "-frames:v", "1", png]).exitCode).toBe(0);
    const meta = await sharp(png).metadata(); expect([meta.width, meta.height]).toEqual([size, size * 2]);
    const pixels = await sharp(png).removeAlpha().raw().toBuffer(), at = (x: number, y: number) => pixels[(y * size + x) * 3]!;
    expect(at(240, size + 240)).toBeGreaterThan(235); expect(at(5, size + 5)).toBeLessThan(20); // alpha: opaque in the disc, clear outside
    expect(Math.abs(at(240, 240) - 200)).toBeGreaterThan(5); // the colour inside the disc comes from the video, not the cutout
  });

  test("an empty video is a plain failure", async () => {
    const ff = findFfmpeg(); if (!ff) return;
    const dir = temp(), bad = join(dir, "bad.mp4"); writeFileSync(bad, "not a video");
    const rest = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } } }).png().toBuffer();
    mkdirSync(dir, { recursive: true });
    expect(((await composeTalkingClip({ video: bad, rest }).catch((e) => e)) as LipSyncError).code).toBe("failed");
  });
});
