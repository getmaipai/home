// COMP-22: writes the files of an instant pack in the existing pack format (pack.json, rest.webp, clips with their track sidecars, the mouth
// tile atlas, a no-op expression layer), so the kit's CompanionPackPlayer and usePackSpeech play it unchanged. Pure file writing: no model, no
// Stack. The mouth layer is the kit's "tile" kind (a whole lower-face tile per letter pasted over the live face, the same kind the stylised
// packs use): slots 0..7 are the letters A..H, slots from `base` are the baked in-betweens of every ordered pair of letters.
import sharp from "sharp";
import { deflateSync } from "node:zlib";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeDir } from "@/lib/classFolders";

export const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export type Letter = (typeof LETTERS)[number];
export const PACK_TILE = 480;
export const IDLE_FPS = 24;
export const EMOTION_KINDS = ["angry", "excited", "alarmed", "sad"] as const;
export const DESKTOP_BUDGET = 12_582_912;
/** The in-between weight baked between two letters (one step: the player picks the nearest of `ts`). */
export const MORPH_TS = [0.5];
export const ATLAS_COLS = 10;
export const MAKER_NAME = "MaiPai Home preview";

export interface Box { x: number; y: number; w: number; h: number }
export type Affine = [number, number, number, number, number, number];
export const IDENTITY: Affine = [1, 0, 0, 0, 1, 0];

export interface MouthTile { box: [number, number, number, number]; tw: number; th: number }

/** The tile around the mouth box: wide enough that the paste edge falls on plain skin, inside the 480 frame. */
export function mouthTileOf(box: Box, frame = PACK_TILE): MouthTile {
  const padX = Math.max(14, Math.round(box.w * 0.4)), padY = Math.max(12, Math.round(box.h * 1.0));
  const x0 = Math.max(0, Math.floor(box.x - padX)), y0 = Math.max(0, Math.floor(box.y - padY));
  const x1 = Math.min(frame, Math.ceil(box.x + box.w + padX)), y1 = Math.min(frame, Math.ceil(box.y + box.h + padY));
  const tw = Math.max(8, x1 - x0), th = Math.max(8, y1 - y0);
  return { box: [x0, y0, tw, th], tw, th };
}

/**
 * The blend mask: 0 on the outer 4 px (the ring the player samples the live colour from), then a smooth rise to 1 well inside. Red plane, like the shipped cartoon packs.
 * `body` is the picture's own alpha over the tile (one byte a pixel). The player paints the tile with the mask as its only alpha, so where the tile reaches past the
 * character (a wide mouth near the cheek, a chin) the mask must fall to a near-zero floor (0.02: not a ring pixel, not a core pixel, invisible) or the tile's empty corners
 * show as a dark box. The floor starts 3 px inside the edge, softened over 3 px, and ring pixels stay inside the character so the colour sample never reads empty space.
 */
export function mouthMask(tw: number, th: number, body?: Uint8Array): Uint8Array {
  const out = new Uint8Array(tw * th * 4), feather = Math.max(6, Math.min(tw, th) * 0.28);
  let inside: Float32Array | null = null;
  if (body) {
    const solid = new Uint8Array(tw * th), R = 3;
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      let all = 1;
      for (let dy = -R; dy <= R && all; dy++) for (let dx = -R; dx <= R; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= tw || yy >= th) continue; if (body[yy * tw + xx]! < 250) { all = 0; break; } }
      solid[y * tw + x] = all;
    }
    inside = new Float32Array(tw * th);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { let sum = 0, n = 0; for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= tw || yy >= th) continue; sum += solid[yy * tw + xx]!; n++; } inside[y * tw + x] = solid[y * tw + x] ? sum / n : Math.min(sum / n, 0.98); }
  }
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    const d = Math.min(x, y, tw - 1 - x, th - 1 - y), t = Math.min(1, Math.max(0, (d - 4) / feather)), f = t * t * (3 - 2 * t), q = (y * tw + x) * 4;
    const s = inside ? inside[y * tw + x]! : 1, m = s >= 0.999 ? f : Math.max(0.02, f * s), v = Math.round(255 * m);
    out[q] = out[q + 1] = out[q + 2] = v; out[q + 3] = 255;
  }
  return out;
}

const blend = (a: Uint8Array, b: Uint8Array, t: number): Uint8Array => {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i += 4) {
    const wa = a[i + 3]! * (1 - t), wb = b[i + 3]! * t, w = wa + wb;
    if (w <= 0) continue;
    out[i] = Math.round((a[i]! * wa + b[i]! * wb) / w); out[i + 1] = Math.round((a[i + 1]! * wa + b[i + 1]! * wb) / w); out[i + 2] = Math.round((a[i + 2]! * wa + b[i + 2]! * wb) / w);
    out[i + 3] = Math.round(w);
  }
  return out;
};

/** The atlas of tile slots: the eight letters, then the in-betweens of every ordered pair (pair = from * 8 + to, one slot per entry of MORPH_TS). */
export function buildAtlas(tiles: Record<Letter, Uint8Array>, tw: number, th: number): { data: Uint8Array; width: number; height: number; slots: number } {
  const base = 8, slots = base + 64 * MORPH_TS.length, rows = Math.ceil(slots / ATLAS_COLS), width = ATLAS_COLS * tw, height = rows * th;
  const data = new Uint8Array(width * height * 4);
  const put = (slot: number, tile: Uint8Array): void => {
    const col = slot % ATLAS_COLS, row = Math.floor(slot / ATLAS_COLS);
    for (let y = 0; y < th; y++) data.set(tile.subarray(y * tw * 4, (y + 1) * tw * 4), ((row * th + y) * width + col * tw) * 4);
  };
  LETTERS.forEach((l, i) => put(i, tiles[l]));
  for (let from = 0; from < 8; from++) for (let to = 0; to < 8; to++) MORPH_TS.forEach((t, k) => {
    put(base + (from * 8 + to) * MORPH_TS.length + k, from === to ? tiles[LETTERS[from]!] : blend(tiles[LETTERS[from]!], tiles[LETTERS[to]!], t));
  });
  return { data, width, height, slots };
}

const raw = (data: Uint8Array, width: number, height: number) => sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } });

export interface ClipFile { name: string; mp4: Uint8Array; transforms: Affine[]; }
export interface FormatInput {
  id: string; name: string; kind: "photo" | "stylised"; created: string;
  rest: Uint8Array; /** RGBA PNG, already 480x480 */
  /** RGBA PNG per letter, 480x480. Absent: every shape is the rest mouth (the idle stage; a photo human or a character with no mouth never gets drawn shapes). */
  letters?: Record<Letter, Uint8Array>;
  mouthBox: Box; mp4: Uint8Array; transforms: Affine[]; fps?: number; frames: number;
  /** COMP-23: the speak state's own clip (the idle loop plus a gentle nod or pulse). Absent: the speak state plays the idle loop. */
  speak?: { mp4: Uint8Array; transforms: Affine[] };
  /** Which stage wrote this pack and how the character speaks, kept in build-report.json (the pack spec's provenance has no room for it). */
  stage?: "idle" | "talking"; cue?: "mouth" | "nod" | "pulse";
  dir: string;
}
export interface FormatResult { bytes: number; files: string[]; notes: string[]; atlasSlots: number }

/** The states the pack spec requires, each playing the one idle loop (two idle clips are required: the second is a copy the player alternates with). */
export const CLIP_PLAN: ReadonlyArray<{ state: "idle" | "listen" | "think" | "speak"; names: readonly string[] }> = [
  { state: "idle", names: ["idle1", "idle2"] }, { state: "listen", names: ["listen"] }, { state: "think", names: ["think"] }, { state: "speak", names: ["speak"] },
];

const walkSize = (dir: string): number => { let total = 0; for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) if (e.isFile() && e.name !== "build-report.json") total += statSync(join(e.parentPath, e.name)).size; return total; };

/** Sets pack.json's budget to the folder's current total plus a little slack (a clip that grew needs it). False when the total no longer fits the desktop budget. */
export function refitBudget(dir: string): boolean {
  const path = join(dir, "pack.json"), pack = JSON.parse(readFileSync(path, "utf8")) as { budget?: { bytes: number } };
  const total = walkSize(dir) + 64;
  if (total > DESKTOP_BUDGET) return false;
  pack.budget = { ...(pack.budget ?? {}), bytes: total }; writeFileSync(path, JSON.stringify(pack));
  return true;
}

export async function writeInstantPack(input: FormatInput): Promise<FormatResult> {
  const { dir } = input, fps = input.fps ?? IDLE_FPS, notes: string[] = [];
  for (const sub of ["clips", "emotion"]) makeDir(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, "rest.webp"), await sharp(input.rest).ensureAlpha().webp({ lossless: true }).toBuffer());
  // The pack spec requires a mouth layer. Without drawn shapes (the idle stage; a photo human; a character with no mouth) all eight shapes are the rest picture's own
  // mouth, so nothing moves there and the character speaks with the nod or pulse in its speak clip.
  const restLetters = Object.fromEntries(LETTERS.map((l) => [l, input.rest])) as Record<Letter, Uint8Array>;
  const atlasSlots = await writeMouthFiles(dir, input.rest, input.letters ?? restLetters, input.mouthBox);
  if (!input.letters) notes.push("mouth layer: the rest mouth in every shape (no drawn mouth shapes, so the mouth does not move)");

  // Expression layer: the spec requires one, and the instant pack has no expression pictures, so every kind is a no-op (zero flow, transparent patch).
  const region: [number, number, number, number] = [0, 0, 16, 16];
  const zeroFlow = deflateSync(Buffer.alloc(region[2] * region[3] * 2 * 2), { level: 9 }), blank = await raw(new Uint8Array(region[2] * region[3] * 4).map((_, i) => (i % 4 === 3 ? 0 : 128)), region[2], region[3]).webp({ lossless: true }).toBuffer();
  for (const kind of EMOTION_KINDS) { writeFileSync(join(dir, "emotion", `${kind}.flow.bin.z`), zeroFlow); writeFileSync(join(dir, "emotion", `${kind}.webp`), blank); }
  writeFileSync(join(dir, "emotion/meta.json"), JSON.stringify({ doc: "instant preview: no expression pictures, every kind is a no-op", region, kinds: Object.fromEntries(EMOTION_KINDS.map((k) => [k, { resEase: [0.15, 0.95], flowFull: 1 }])) }));
  notes.push("expression layer: none in the quick preview (the angry, excited, alarmed and sad kinds do nothing until the higher quality pack replaces it)");

  // Clips: the one idle loop under every state's file name, each with its track sidecar.
  const states: Record<string, unknown[]> = {};
  // The track is exact (made from the same warp as the frames), so its residual is 0 px and the player never fades the mouth for a poor fit.
  const displacement = input.transforms.map(() => 0);
  for (const { state, names } of CLIP_PLAN) {
    states[state] = names.map((name) => {
      const own = state === "speak" && input.speak ? input.speak : { mp4: input.mp4, transforms: input.transforms };
      writeFileSync(join(dir, "clips", `${name}.mp4`), own.mp4);
      writeFileSync(join(dir, "clips", `${name}.track.json`), JSON.stringify({ fps, frames: input.frames, res: displacement, m: own.transforms }));
      return { id: `${input.id}-${name}`, file: `clips/${name}.mp4`, fps, frames: input.frames, rest: { first: 0, last: input.frames - 1 }, track: displacement, trackFile: `clips/${name}.track.json`, encoding: "stacked-alpha-h264" };
    });
  }

  const b = input.mouthBox;
  const pack: Record<string, unknown> = {
    version: 1, id: input.id, name: input.name, source: { x0: 0, size: PACK_TILE }, tile: { desktop: PACK_TILE }, states,
    mouth: mouthManifest(b),
    emotion: { dir: "emotion", kinds: [...EMOTION_KINDS], flowEncoding: "int16-deflate" },
    rest: "rest.webp",
    life: { nod: 1, brow: 1, gazeL: 1, gazeR: 1, gazeU: 1, eyeWide: 1, eyeSquint: 1, eyeClosed: 1, eyeHalf: 1, mCorner: 1, mAsymL: 1, mAsymR: 1, mUpper: 1, mPress: 1, mNostril: 1, mWrinkle: 1, smile: 1, mBrow: 1 },
    budget: { bytes: 1 }, provenance: { maker: MAKER_NAME, makerVersion: "1", source: input.kind, created: input.created },
  };
  // pack.json counts in its own budget: write once to learn the size, then set the budget to the total plus a little slack.
  writeFileSync(join(dir, "pack.json"), JSON.stringify(pack));
  const total = Math.min(DESKTOP_BUDGET, walkSize(dir) + 64);
  (pack.budget as { bytes: number }).bytes = total;
  writeFileSync(join(dir, "pack.json"), JSON.stringify(pack));
  writeFileSync(join(dir, "build-report.json"), JSON.stringify({ instant: true, stage: input.stage ?? (input.letters ? "talking" : "idle"), cue: input.cue ?? (input.letters ? "mouth" : null), notes }));
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1));
  return { bytes: walkSize(dir), files, notes, atlasSlots };
}

const mouthManifest = (b: Box) => ({ letters: { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5, G: 6, H: 7, wide: 8 }, anchor: { x: b.x / PACK_TILE, y: b.y / PACK_TILE, w: b.w / PACK_TILE, h: b.h / PACK_TILE }, calm: { dir: "mouth/calm" } });

/** The mouth tile atlas, its blend mask and its meta, under `mouth/calm`. Returns the number of atlas slots. */
async function writeMouthFiles(dir: string, rest: Uint8Array, letters: Record<Letter, Uint8Array>, mouthBox: Box): Promise<number> {
  makeDir(join(dir, "mouth/calm"), { recursive: true });
  const tile = mouthTileOf(mouthBox), [bx, by, tw, th] = tile.box, tiles = {} as Record<Letter, Uint8Array>;
  for (const l of LETTERS) tiles[l] = new Uint8Array(await sharp(letters[l]).ensureAlpha().extract({ left: bx, top: by, width: tw, height: th }).raw().toBuffer());
  const atlas = buildAtlas(tiles, tw, th);
  writeFileSync(join(dir, "mouth/calm/atlas.webp"), await raw(atlas.data, atlas.width, atlas.height).webp({ quality: 92, alphaQuality: 100, effort: 2 }).toBuffer());
  const body = new Uint8Array(await sharp(rest).ensureAlpha().extract({ left: bx, top: by, width: tw, height: th }).extractChannel(3).raw().toBuffer());
  writeFileSync(join(dir, "mouth/calm/alpha.webp"), await raw(mouthMask(tw, th, body), tw, th).webp({ lossless: true }).toBuffer());
  writeFileSync(join(dir, "mouth/calm/meta.json"), JSON.stringify({ tw, th, cols: ATLAS_COLS, box: [bx, by, tw, th], letters: "ABCDEFGH", ts: MORPH_TS, base: 8 }));
  return atlas.slots;
}

/**
 * COMP-23, the talking stage: adds the drawn mouth layer to an idle-stage pack folder (everything else, the clips and their tracks, stays byte for byte).
 * The pack's budget is set again for the new total. The folder is a copy the caller made; it is not installed here.
 */
export async function addMouthLayer(dir: string, input: { rest: Uint8Array; letters: Record<Letter, Uint8Array>; mouthBox: Box }): Promise<{ atlasSlots: number; bytes: number }> {
  const atlasSlots = await writeMouthFiles(dir, input.rest, input.letters, input.mouthBox);
  const path = join(dir, "pack.json"), pack = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> & { budget: { bytes: number } };
  pack.mouth = mouthManifest(input.mouthBox);
  writeFileSync(path, JSON.stringify(pack));
  pack.budget.bytes = Math.min(DESKTOP_BUDGET, walkSize(dir) + 64);
  writeFileSync(path, JSON.stringify(pack));
  const reportPath = join(dir, "build-report.json");
  let report: Record<string, unknown> = {}; try { report = JSON.parse(readFileSync(reportPath, "utf8")) as Record<string, unknown>; } catch { /* a fresh report */ }
  writeFileSync(reportPath, JSON.stringify({ ...report, instant: true, stage: "talking", cue: "mouth" }));
  return { atlasSlots, bytes: walkSize(dir) };
}
