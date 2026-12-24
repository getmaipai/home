import sharp from "sharp";
import { LETTER_LIP } from "@/lib/companionPackMaker";

/**
 * COMP-20: the calm mouth letters B to H for a stylised or non-human character, drawn from the character's own mouth area instead of
 * asked from the picture model. The model's seven masked edits of a felt puppet were far too big (the Stack's in-between check refused
 * the set), so the shapes are plain ellipses and lips sized from the same per-letter lip ratios the photo path uses, in the colors read
 * from around the rest mouth, feathered, and composited on the real picture. Everything outside the mouth box is left byte for byte.
 * The set still goes through the picture check and the Stack's shape bake and quality measure unchanged.
 */

export type MouthStrategy = "model-edit" | "procedural";

/** Which way the stylised mouth pictures are made. Photo characters never use this path (the face tools move their lips); a stylised character is drawn, except one whose starting picture is styled photorealistic, which asks the model first and is drawn only when the Stack's check refuses the model's set. */
export function mouthStrategyFor(look: { shapes: "photo" | "stylised"; style?: string | null }): MouthStrategy {
  if (look.shapes === "photo") return "model-edit";
  return look.style === "photorealistic" ? "model-edit" : "procedural";
}

/** The plain note on a pack whose mouths were drawn after the model's edits were refused. */
export const PACK_NOTE_DRAWN_MOUTH = "mouth shapes: drawn from the character's own mouth colors because the picture model's mouth edits did not pass the quality check";
/** The note on a pack whose mouths were drawn from the start (a stylised character). */
export const PACK_NOTE_DRAWN_MOUTH_STYLISED = "mouth shapes: drawn from the character's own mouth colors (a stylised character)";

/** The reasons the Stack gives when the mouth set itself is the problem (not an outage): the only case the model-edit path falls back to a drawn set. */
export const MOUTH_SET_REFUSED = /in-between|jump by|opening|mouth pictures that differ/i;

export type DrawnLetter = "B" | "C" | "D" | "E" | "F" | "G" | "H";
/** How tall the opening grows per unit of lip ratio, in face heights: H (lip 0.092) opens to about 13 percent of the face, D (0.04) to 7, so a speaking mouth reads as open at phone size; the Stack's calm limit is 16 percent. The first value (0.55) drew B, C and D as one thin slit. */
const OPEN_PER_LIP = 1.2;
/** Width of each letter's opening against the rest mouth line: rounded letters (OH, OO) are narrow, the EE smile is a little wider, the pressed M and B is short. */
const WIDTH: Record<DrawnLetter, number> = { B: 1, C: 1, D: 0.9, E: 0.55, F: 0.45, G: 1.08, H: 0.7 };
export const DRAWN_LETTERS = Object.keys(WIDTH) as DrawnLetter[];

type Rgb = [number, number, number];
const luma = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b;
const median = (v: number[]): number => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0; };

export interface MouthLook { skin: Rgb; dark: Rgb; cx: number; cy: number; width: number; lineH: number }

/** The character's own mouth: the skin color just around the box, the dark of the rest mouth line inside it, and where that line sits. */
export function readMouth(raw: Uint8Array, w: number, h: number, box: [number, number, number, number]): MouthLook {
  const [bx, by, bw, bh] = box, pad = Math.max(4, Math.round(Math.min(bw, bh) * 0.25));
  const ring: number[][] = [[], [], []];
  for (let y = Math.max(0, by - pad); y < Math.min(h, by + bh + pad); y++) for (let x = Math.max(0, bx - pad); x < Math.min(w, bx + bw + pad); x++) {
    if (x >= bx && x < bx + bw && y >= by && y < by + bh) continue;
    const o = (y * w + x) * 4; if (raw[o + 3]! < 128) continue;
    for (let c = 0; c < 3; c++) ring[c]!.push(raw[o + c]!);
  }
  const inside: Array<{ x: number; y: number; l: number; rgb: Rgb }> = [];
  for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) { const o = (y * w + x) * 4; if (raw[o + 3]! < 128) continue; inside.push({ x, y, l: luma(raw[o]!, raw[o + 1]!, raw[o + 2]!), rgb: [raw[o]!, raw[o + 1]!, raw[o + 2]!] }); }
  const skin: Rgb = ring[0]!.length ? [median(ring[0]!), median(ring[1]!), median(ring[2]!)] : inside.length ? [...inside[0]!.rgb] as Rgb : [128, 128, 128];
  const skinL = luma(...skin), byDark = [...inside].sort((a, b) => a.l - b.l), low = byDark[0]?.l ?? 0, take = byDark.filter((p) => p.l <= low + 0.25 * Math.max(1, skinL - low)); // the darkest shade of the mouth line, not its blend with the skin
  let dark: Rgb = take.length ? [0, 1, 2].map((c) => Math.round(take.reduce((s, p) => s + p.rgb[c]!, 0) / take.length)) as Rgb : [skin[0] * 0.35, skin[1] * 0.35, skin[2] * 0.35];
  const darkL = luma(...dark), found = skinL - darkL >= 25; // no visible mouth line: a darker shade of the skin
  if (!found) dark = [Math.round(skin[0] * 0.35), Math.round(skin[1] * 0.35), Math.round(skin[2] * 0.35)];
  const cut = found ? skinL - 0.5 * (skinL - darkL) : -1, line = inside.filter((p) => p.l < cut);
  if (line.length < 4) return { skin, dark, cx: bx + bw / 2, cy: by + bh / 2, width: bw * 0.7, lineH: Math.max(2, bh * 0.15) };
  const xs = line.map((p) => p.x).sort((a, b) => a - b), ys = line.map((p) => p.y).sort((a, b) => a - b), at = (v: number[], q: number) => v[Math.min(v.length - 1, Math.floor(v.length * q))]!;
  return { skin, dark, cx: (at(xs, 0.03) + at(xs, 0.97)) / 2, cy: median(ys), width: Math.max(8, at(xs, 0.97) - at(xs, 0.03) + 1), lineH: Math.max(2, at(ys, 0.9) - at(ys, 0.1) + 1) };
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Coverage of a feathered ellipse at a pixel: 1 inside, 0 outside, soft across `feather` pixels. */
function coverage(x: number, y: number, cx: number, cy: number, rx: number, ry: number, feather: number): number {
  const d = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
  return clamp01((1 - d) * Math.min(rx, ry) / feather + 0.5);
}

export interface DrawnSet { frames: Record<DrawnLetter, Uint8Array>; /** The only region any letter touches, [x, y, w, h] in the picture's pixels. */ region: [number, number, number, number] }

/** Draw B to H on the real picture. `box` is the mouth box in the picture's pixels; `faceHeightPx` sizes the openings (the box's height times four when absent). */
export async function drawMouthSet(source: Uint8Array, box: [number, number, number, number], faceHeightPx: number | null): Promise<DrawnSet> {
  const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true }), w = info.width, h = info.height;
  const bx = Math.max(0, Math.round(box[0])), by = Math.max(0, Math.round(box[1])), bw = Math.min(w - bx, Math.round(box[2])), bh = Math.min(h - by, Math.round(box[3]));
  const region: [number, number, number, number] = [bx, by, bw, bh];
  const m = readMouth(data, w, h, region), face = faceHeightPx && faceHeightPx > 0 ? faceHeightPx : bh * 4;
  const restTop = m.cy - m.lineH / 2, feather = Math.max(1.2, Math.min(bh, bw) * 0.04), frames = {} as Record<DrawnLetter, Uint8Array>;
  const rim: Rgb = [0, 1, 2].map((c) => Math.round(m.skin[c]! * 0.55 + m.dark[c]! * 0.45)) as Rgb;
  for (const letter of DRAWN_LETTERS) {
    const out = Buffer.from(data), lip = LETTER_LIP[letter] ?? 0.03;
    const open = Math.max(m.lineH, face * (0.02 + OPEN_PER_LIP * lip)), ry = Math.max(1, Math.min(open / 2, bh / 2 - 2)), rx = Math.max(2, Math.min((m.width / 2) * WIDTH[letter], bw / 2 - 2));
    const cy = Math.min(by + bh - 1 - ry, Math.max(by + 1 + ry, restTop + ry)), cx = Math.min(bx + bw - 1 - rx, Math.max(bx + 1 + rx, m.cx)), lw = Math.max(1, Math.min(rx, ry) * 0.3);
    // first the rest mouth line is covered with the character's own skin, so a narrow letter leaves no stray line beside it
    const coverRx = Math.min(bw / 2 - 1, m.width / 2 + 2), coverRy = Math.min(bh / 2 - 1, Math.max(m.lineH / 2 + 2, ry + lw + 1));
    for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) {
      const o = (y * w + x) * 4; if (out[o + 3]! < 128) continue;
      const layers: Array<[number, Rgb]> = [
        [coverage(x, y, m.cx, Math.min(by + bh - 1 - coverRy, Math.max(by + 1 + coverRy, m.cy)), coverRx, coverRy, feather), m.skin],
        [coverage(x, y, cx, cy, rx + lw, ry + lw, feather), rim],
        [coverage(x, y, cx, cy, rx, ry, feather), m.dark],
      ];
      for (const [a, col] of layers) if (a > 0) for (let c = 0; c < 3; c++) out[o + c] = Math.round(out[o + c]! * (1 - a) + col[c]! * a);
    }
    frames[letter] = new Uint8Array(await sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
  }
  return { frames, region };
}
