import { expect, test } from "bun:test";
import sharp from "sharp";
import { encodeWavClip } from "@/lib/voiceShift";
import { visemesFor, visemesFromAudio, visemesFromTimings } from "./visemes";
import { renderTalkingFrames } from "./talkingFrames";

const SR = 16000, FPS = 24;
type Seg = { from: number; to: number; hz: number[] };
/** A synthetic line: silence, then voiced vowel stretches (an open-vowel tone near 800 Hz), with silence between. */
const LINE: Seg[] = [{ from: 0.5, to: 1.1, hz: [800, 1600] }, { from: 1.6, to: 2.2, hz: [700, 1400] }];
const SECONDS = 2.8;
function lineWav(): Uint8Array {
  const samples = new Float32Array(Math.round(SECONDS * SR));
  for (const seg of LINE) for (let i = Math.round(seg.from * SR); i < Math.round(seg.to * SR); i++) {
    samples[i] = seg.hz.reduce((sum, hz, k) => sum + Math.sin((2 * Math.PI * hz * i) / SR) / (k + 1), 0) * 0.3;
  }
  return encodeWavClip({ samples, sampleRate: SR });
}
const voicedAt = (t: number, margin: number) => LINE.some((s) => t >= s.from + margin && t <= s.to - margin);
const silentAt = (t: number, margin: number) => LINE.every((s) => t < s.from - margin || t > s.to + margin);

test("audio: closed shape in at least 90% of silent frames", () => {
  const frames = visemesFromAudio(lineWav(), { fps: FPS });
  const silent = frames.filter((f) => silentAt(f.t, 0.15));
  expect(silent.length).toBeGreaterThan(20);
  expect(silent.filter((f) => f.letter === "A").length / silent.length).toBeGreaterThanOrEqual(0.9);
});

test("audio: open shape (C, D or E) in at least 90% of voiced vowel frames", () => {
  const frames = visemesFromAudio(lineWav(), { fps: FPS });
  const voiced = frames.filter((f) => voicedAt(f.t, 0.1));
  expect(voiced.length).toBeGreaterThan(15);
  expect(voiced.filter((f) => ["C", "D", "E"].includes(f.letter) && f.openness > 0.3).length / voiced.length).toBeGreaterThanOrEqual(0.9);
});

test("audio: mouths lead the sound by about 30 ms and the frame count matches the clip", () => {
  const frames = visemesFromAudio(lineWav(), { fps: FPS });
  expect(frames.length).toBe(Math.floor(SECONDS * FPS));
  const firstOpen = frames.find((f) => f.letter !== "A")!;
  expect(firstOpen.t).toBeLessThanOrEqual(0.5 + 1 / FPS);
});

test("audio: a file that is not a WAV gives no frames, never a throw", () => {
  expect(visemesFromAudio(new Uint8Array(10), { fps: FPS })).toEqual([]);
});

test("timings: phones map through the kit's own phoneme-to-shape table, pauses close the mouth", () => {
  const out = visemesFromTimings([
    { phone: "M", t0: 0, t1: 0.1 }, { phone: "AA", t0: 0.1, t1: 0.3 }, { phone: "UW", t0: 0.3, t1: 0.5 },
    { phone: "IY", t0: 0.5, t1: 0.6 }, { phone: "_", t0: 0.6, t1: 0.9 },
  ]);
  expect(out.map((v) => v.letter)).toEqual(["A", "D", "F", "B", "A"]);
  expect(out.map((v) => v.t)).toEqual([0, 0.1, 0.3, 0.5, 0.6]);
});

test("timings: the mouth closes after the last phone", () => {
  const out = visemesFromTimings([{ phone: "AA", t0: 0, t1: 0.2 }]);
  expect(out[out.length - 1]).toEqual({ t: 0.2, letter: "A" });
});

test("fallback: no timings falls back to the audio, and nothing at all gives source none", () => {
  const wav = lineWav();
  const viaAudio = visemesFor({ timings: [], wav, fps: FPS });
  expect(viaAudio.source).toBe("audio");
  expect(viaAudio.visemes.length).toBeGreaterThan(0);
  expect(visemesFor({ timings: undefined, wav, fps: FPS }).source).toBe("audio");
  const withTimings = visemesFor({ timings: [{ phone: "AA", t0: 0, t1: 0.2 }], wav, fps: FPS });
  expect(withTimings.source).toBe("timings");
  expect(visemesFor({ fps: FPS })).toEqual({ source: "none", visemes: [] });
});

const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
const W = 40, H = 40;
const solid = (v: number) => Buffer.alloc(W * H * 4, v);
test("talking frames: one frame per tick, the mouth box shows the viseme's shape, the rest stays the idle frame", async () => {
  const rig = { frame: { w: W, h: H }, mouth: { box: { x: 10, y: 20, w: 10, h: 6 } } };
  const shapes = Object.fromEntries(LETTERS.map((l, i) => [l, null as unknown as Buffer]));
  for (const [i, l] of LETTERS.entries()) shapes[l] = await sharp(solid(10 * (i + 1)), { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
  const frames: Buffer[] = [];
  for await (const f of renderTalkingFrames(rig, [{ t: 0, letter: "A" }, { t: 0.5, letter: "D" }], {
    drawMouthShapes: async () => shapes as Record<(typeof LETTERS)[number], Buffer>, idleFrame: () => solid(200), fps: 4, seconds: 1,
  })) frames.push(f);
  expect(frames.length).toBe(4);
  const at = (f: Buffer, x: number, y: number) => f[(y * W + x) * 4]!;
  expect(at(frames[0]!, 12, 22)).toBe(10);   // A
  expect(at(frames[3]!, 12, 22)).toBe(40);   // D
  expect(at(frames[3]!, 2, 2)).toBe(200);    // outside the box is the idle frame
});
