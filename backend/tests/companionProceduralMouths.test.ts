import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { DRAWN_LETTERS, drawMouthSet, mouthStrategyFor, readMouth, type DrawnLetter } from "@/lib/companionProceduralMouths";

// A synthetic felt puppet drawn here: a flat green head on a magenta key, two big eyes, a dark wide mouth line. No real character.
const W = 640, H = 480, BOX: [number, number, number, number] = [200, 300, 240, 70], FACE = 300;
const GREEN: [number, number, number] = [90, 170, 60], MOUTH: [number, number, number] = [60, 20, 20];
type Draw = (x: number, y: number) => [number, number, number] | null;
async function raster(draw: Draw): Promise<Uint8Array> {
  const raw = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = draw(x, y) ?? [255, 0, 255], o = (y * W + x) * 4; raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = 255; }
  return new Uint8Array(await sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer());
}
const inEllipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const head: Draw = (x, y) => {
  if (!inEllipse(x, y, 320, 260, 260, 220)) return null;
  for (const ex of [220, 420]) { if (inEllipse(x, y, ex, 130, 70, 70)) return inEllipse(x, y, ex + 10, 135, 28, 28) ? [0, 0, 0] : [250, 250, 250]; }
  if (y >= 332 && y <= 338 && x >= 210 && x <= 430) return MOUTH; // the rest mouth line
  return GREEN;
};
const restPicture = () => raster(head);
const raw = async (png: Uint8Array) => (await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })).data;
const grey = (d: Uint8Array | Buffer, o: number) => 0.299 * d[o]! + 0.587 * d[o + 1]! + 0.114 * d[o + 2]!;
const inBox = (x: number, y: number) => x >= BOX[0] && x < BOX[0] + BOX[2] && y >= BOX[1] && y < BOX[1] + BOX[3];

/** A local stand-in for the Stack's in-between measure (the real one stays in the Stack and is untouched): the biggest mean grey change inside the mouth box between two neighbouring letters of the rest, B, C ... H run. Limit 30. */
async function calmStep(rest: Uint8Array, frames: Record<string, Uint8Array>): Promise<number> {
  const seq = [await raw(rest), ...(await Promise.all(DRAWN_LETTERS.map((l) => raw(frames[l]!))))];
  let worst = 0;
  for (let i = 1; i < seq.length; i++) { let sum = 0, n = 0; for (let y = BOX[1]; y < BOX[1] + BOX[3]; y++) for (let x = BOX[0]; x < BOX[0] + BOX[2]; x++) { const o = (y * W + x) * 4; sum += Math.abs(grey(seq[i]!, o) - grey(seq[i - 1]!, o)); n++; } worst = Math.max(worst, sum / n); }
  return worst;
}
/** A set that mimics the real failure: huge open mouths with a pink tongue, as the picture model made for a felt puppet. */
async function modelSet(): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  for (const [i, l] of DRAWN_LETTERS.entries()) {
    const big = i === 2 || i === 4 || i === 6, ry = big ? 33 : 6 + i * 2, rx = big ? 105 : 60 + i * 5;
    out[l] = await raster((x, y) => { const c = head(x, y); if (!c || !inEllipse(x, y, 320, 335, rx, ry)) return c; return y > 335 && big ? [230, 120, 140] : [30, 8, 8]; });
  }
  return out;
}

describe("COMP-20: drawn mouth shapes for a stylised character", () => {
  test("the strategy: photo and photorealistic ask the model, a stylised character is drawn", () => {
    expect(mouthStrategyFor({ shapes: "photo" })).toBe("model-edit");
    expect(mouthStrategyFor({ shapes: "stylised", style: "photorealistic" })).toBe("model-edit");
    for (const style of [undefined, null, "keep", "felt", "pixar"]) expect(mouthStrategyFor({ shapes: "stylised", style })).toBe("procedural");
  });

  test("it reads the puppet's own skin and mouth colors and where the rest line sits", async () => {
    const d = await raw(await restPicture()), m = readMouth(d, W, H, BOX);
    expect(m.skin).toEqual(GREEN); expect(m.dark).toEqual(MOUTH);
    expect(Math.abs(m.cx - 320)).toBeLessThan(3); expect(Math.abs(m.cy - 335)).toBeLessThan(3); expect(m.width).toBeGreaterThan(150);
  });

  test("the drawn set passes the in-between measure; the model-like set with huge mouths does not", async () => {
    const rest = await restPicture(), drawn = await drawMouthSet(rest, BOX, FACE);
    expect(Object.keys(drawn.frames)).toEqual([...DRAWN_LETTERS]);
    const good = await calmStep(rest, drawn.frames), bad = await calmStep(rest, await modelSet());
    expect(good).toBeLessThan(30); expect(bad).toBeGreaterThan(30); // the measure still bites
    // the letters differ from each other (the mouth moves) and openings grow with the lip ratio: D is taller than B
    const dark = async (l: DrawnLetter) => { const d = await raw(drawn.frames[l]); let n = 0; for (let y = BOX[1]; y < BOX[1] + BOX[3]; y++) for (let x = BOX[0]; x < BOX[0] + BOX[2]; x++) if (grey(d, (y * W + x) * 4) < 70) n++; return n; };
    expect(await dark("D")).toBeGreaterThan(await dark("B")); expect(await dark("H")).toBeGreaterThan(await dark("B"));
  });

  test("the opening is big enough to see: a speaking mouth gap grows B to H, D is already a clear gap, and H stays under the Stack's 16 percent limit", async () => {
    const rest = await restPicture(), drawn = await drawMouthSet(rest, BOX, FACE);
    // The Stack's own measure: the tallest unbroken run of dark pixels in the middle columns of the mouth box.
    const gap = async (l: DrawnLetter) => { const d = await raw(drawn.frames[l]); let best = 0; for (let x = 300; x <= 340; x += 4) { let run = 0; for (let y = BOX[1]; y < BOX[1] + BOX[3]; y++) { run = grey(d, (y * W + x) * 4) < 70 ? run + 1 : 0; best = Math.max(best, run); } } return best; };
    const gaps = []; for (const l of DRAWN_LETTERS) gaps.push(await gap(l));
    for (let i = 1; i < gaps.length; i++) expect(gaps[i]!).toBeGreaterThanOrEqual(gaps[i - 1]!);
    expect(await gap("D")).toBeGreaterThanOrEqual(0.05 * FACE); // 5 percent of the face height
    expect(await gap("H")).toBeGreaterThanOrEqual(0.10 * FACE);
    expect(await gap("H")).toBeLessThanOrEqual(0.15 * FACE);
    expect((await gap("H")) - (await gap("B"))).toBeGreaterThanOrEqual(0.07 * FACE);
  });

  test("every pixel outside the mouth box is identical to the real picture, and the box itself changes", async () => {
    const rest = await restPicture(), before = await raw(rest), drawn = await drawMouthSet(rest, BOX, FACE);
    expect(drawn.region).toEqual(BOX);
    for (const l of DRAWN_LETTERS) {
      const after = await raw(drawn.frames[l]); let outside = 0, inside = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; const same = before[o] === after[o] && before[o + 1] === after[o + 1] && before[o + 2] === after[o + 2] && before[o + 3] === after[o + 3]; if (!same) { if (inBox(x, y)) inside++; else outside++; } }
      expect(outside).toBe(0); expect(inside).toBeGreaterThan(20);
    }
  });

  test("a picture with no visible mouth line still gets a plain drawn set inside the box", async () => {
    const blank = await raster((x, y) => (inEllipse(x, y, 320, 260, 260, 220) ? GREEN : null)), drawn = await drawMouthSet(blank, BOX, null);
    const before = await raw(blank), after = await raw(drawn.frames.D); let outside = 0, inside = 0;
    for (let i = 0; i < before.length; i += 4) if (before[i] !== after[i] || before[i + 1] !== after[i + 1] || before[i + 2] !== after[i + 2]) { const p = i / 4; inBox(p % W, Math.floor(p / W)) ? inside++ : outside++; }
    expect(outside).toBe(0); expect(inside).toBeGreaterThan(20);
  });
});
