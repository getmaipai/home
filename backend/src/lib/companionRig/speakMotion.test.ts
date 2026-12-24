import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { buildRig } from "./rig";
import { createIdleRenderer } from "./idle";
import { speakMotionAt, speakTransformsFor, warpSpeakFrame } from "./speakMotion";

// A small synthetic character drawn here: head and shoulders on a transparent background, a dark mouth line. No real picture.
const W = 320, H = 320;
async function character(): Promise<Buffer> {
  const raw = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const head = ((x - 160) / 80) ** 2 + ((y - 130) / 95) ** 2 < 1, shoulders = y > 215 && ((x - 160) / 150) ** 2 + ((y - 330) / 120) ** 2 < 1, mouth = x > 135 && x < 185 && y > 168 && y < 172;
    raw.set(mouth ? [60, 20, 30, 255] : head || shoulders ? [214, 170, 140, 255] : [0, 0, 0, 0], (y * W + x) * 4);
  }
  return sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
}
const meanDiff = (a: Buffer, b: Buffer): number => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!); return s / a.length; };

describe("COMP-23 the speak clip: a gentle nod or pulse added to the idle loop, with no seam", () => {
  for (const motion of ["nod", "pulse"] as const) {
    test(`${motion}: the loop closes exactly and the motion is visible but gentle`, async () => {
      const rig = await buildRig({ cutout: await character(), mouthBox: { x: 130, y: 160, w: 60, h: 20 }, eyes: [], faceHeight: 190 });
      const idle = await createIdleRenderer(rig, { seconds: 3, fps: 24 });
      expect(speakMotionAt(motion, 3, 3, 0.5)).toEqual(speakMotionAt(motion, 0, 3, 0.5)); // the motion at the end is the motion at the start
      const f0 = idle.frameAt(0);
      expect(warpSpeakFrame(rig, f0, motion, 0, 3).equals(f0)).toBe(true); // at t=0 the speak frame is the idle frame, so the seam is zero
      let biggest = 0; for (let i = 0; i < 72; i += 3) biggest = Math.max(biggest, meanDiff(idle.frameAt(i / 24), warpSpeakFrame(rig, idle.frameAt(i / 24), motion, i / 24, 3)));
      expect(biggest).toBeGreaterThan(0.1); expect(biggest).toBeLessThan(12);
    });
  }
  test("the nod drops the head track by a few pixels, never more than eight", () => {
    const rig = { frame: { w: 480, h: 480 } } as never, idle = Array.from({ length: 72 }, () => [1, 0, 0, 0, 1, 0] as [number, number, number, number, number, number]);
    const t = speakTransformsFor(rig, idle, "nod", 3, 24), dip = Math.max(...t.map((a) => a[5]));
    expect(dip).toBeGreaterThan(1.5); expect(dip).toBeLessThan(8); expect(t[0]![5]).toBe(0);
  });
});
