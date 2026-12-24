// Finds the mouth box and the eye outlines of a character cutout, so the instant pack can be made without the person marking them (COMP-22, worker 4).
// Photos use the face landmarks the pack maker already gets from the Stack's talk-frames op. Drawn characters ask the vision role for a box (structured answer,
// validated), then fall back to cheap image analysis (white eye regions, the darkest horizontal band for the mouth). Every failure says which kind it is.
import sharp from "sharp";
import { z } from "zod";
import type { FaceLandmarks, PackOpsClient } from "@/lib/companionPackMaker";
import { complete } from "@/lib/llm";
import { pictureReader } from "@/lib/pictures/ageCheck";
import { PACK_PAUSE_BACKOFF_S, PACK_PAUSE_BUDGET_S } from "./pauseBackoff";

export interface Point { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }
export type AutoInputKind = "photo" | "stylised";
/** `no_face`: nothing face-like was found. `ambiguous`: something was found but not safely (shown to the person to mark by hand). `unavailable`: the Stack's face tools or vision role are paused or down (transient: wait and retry, never close the job). `bad_picture`: the cutout could not be read. */
export type AutoInputFailure = "no_face" | "ambiguous" | "unavailable" | "bad_picture";
export type AutoInputsResult =
  | { ok: true; mouthBox: Box; eyes: Point[][]; source: string; confidence: number; /** Where each part came from when two methods were mixed (source is then "mixed" if they differ). */ parts?: { eyes: string; mouth: string }; notes?: string[] }
  | { ok: false; reason: string; code: AutoInputFailure; transient: boolean };

export const AUTO_NO_FACE_LINE = "No face was found in this picture. Mark the mouth and eyes by hand, or choose a picture where the face is clear.";
/** Shown instead of AUTO_NO_FACE_LINE when the face tools could not be reached: no one answered, so nothing says the face is missing. */
export const AUTO_FINDER_BUSY_LINE = "The computer is busy or restarting, try again in a minute. You can also mark the mouth and eyes by hand.";
export const AUTO_AMBIGUOUS_LINE = "The mouth and eyes could not be found for certain. Mark them by hand to continue.";
export const AUTO_UNAVAILABLE_LINE = "The picture reader is busy or not ready. This will continue on its own.";
export const AUTO_BAD_PICTURE_LINE = "The cutout picture could not be read. Choose the picture again.";

export type VisionAnswer = { kind: "ok"; text: string } | { kind: "down" } | { kind: "bad" };
export type LandmarkAnswer = { kind: "ok"; landmarks: FaceLandmarks | null } | { kind: "down" };
export interface AutoInputDeps {
  /** Photo path: the face landmarks of the cutout (the pack maker's talk-frames op). */
  landmarks?: (cutout: Buffer, signal?: AbortSignal) => Promise<LandmarkAnswer>;
  /** Stylised path: one structured vision-role request for a JPEG of the cutout on white. */
  vision?: (jpeg: Buffer, prompt: string, schema: object) => Promise<VisionAnswer>;
  /** When the vision role is down: wait for it (default, the pause helper retries) or use the classical analysis straight away. */
  onVisionDown?: "wait" | "classical";
}

const fail = (code: AutoInputFailure, reason: string, transient = false): AutoInputsResult => ({ ok: false, code, reason, transient });

/** The landmark dep built from the pack maker's own ops client: the rest picture goes in, its landmarks come out. */
export function landmarksFromOps(ops: Pick<PackOpsClient, "talkFrames">): NonNullable<AutoInputDeps["landmarks"]> {
  return async (cutout, signal) => {
    try { const reply = await ops.talkFrames({ image: new Uint8Array(cutout), letters: ["A"], onJob: () => {}, ...(signal ? { signal } : {}) }); return { kind: "ok", landmarks: reply.sourceLandmarks }; }
    catch (error) {
      // The Stack answered and said the picture has no face (a puppet, an animal, a mug): that is an answer, not an outage. Treating it as "down" made the lookup wait out the whole pause budget (ten minutes) on every drawn character.
      const status = (error as { status?: number } | null)?.status, message = error instanceof Error ? error.message : "";
      if (status === 422 || /no face was (found|detected)|did not find the face/i.test(message)) return { kind: "ok", landmarks: null };
      return { kind: "down" };
    }
  };
}

/** The vision dep over the existing picture-reader role (the same reader the picture checks and the character card use). No reader or a 503 is "down"; any other refusal is "bad". */
export function visionFromRole(): NonNullable<AutoInputDeps["vision"]> {
  return async (jpeg, prompt, schema) => {
    const role = await pictureReader();
    if (!role) return { kind: "down" };
    const result = await complete(role, [{ role: "user", content: prompt, images: [{ id: "auto-inputs", name: "character picture", url: `data:image/jpeg;base64,${jpeg.toString("base64")}`, reservedTokens: 2560 }] }], { temperature: 0, max_tokens: 300, thinking: false, dropReasoning: true, response_format: { type: "json_schema", json_schema: schema as never } });
    if (result.ok) return { kind: "ok", text: result.value.text };
    return result.status === 503 ? { kind: "down" } : { kind: "bad" };
  };
}

// ---------------------------------------------------------------- pixels

interface Pixels { w: number; h: number; rgba: Uint8Array; scale: number /* analysis pixel to cutout pixel */; bbox: Box /* opaque bounds, analysis pixels */ }
const ANALYSIS_MAX = 256;

async function decode(cutout: Buffer): Promise<{ full: { w: number; h: number }; px: Pixels } | null> {
  try {
    const meta = await sharp(cutout, { failOn: "error", limitInputPixels: 40_000_000 }).metadata();
    if (!meta.width || !meta.height) return null;
    const k = Math.min(1, ANALYSIS_MAX / Math.max(meta.width, meta.height));
    const w = Math.max(8, Math.round(meta.width * k)), h = Math.max(8, Math.round(meta.height * k));
    const { data } = await sharp(cutout, { failOn: "error", limitInputPixels: 40_000_000 }).ensureAlpha().resize(w, h, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3]! > 40) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return null;
    return { full: { w: meta.width, h: meta.height }, px: { w, h, rgba: data, scale: meta.width / w, bbox: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } } };
  } catch { return null; }
}

const lumAt = (p: Pixels, x: number, y: number): number => { const i = (y * p.w + x) * 4; return 0.299 * p.rgba[i]! + 0.587 * p.rgba[i + 1]! + 0.114 * p.rgba[i + 2]!; };
const satAt = (p: Pixels, x: number, y: number): number => { const i = (y * p.w + x) * 4, r = p.rgba[i]!, g = p.rgba[i + 1]!, b = p.rgba[i + 2]!, hi = Math.max(r, g, b); return hi === 0 ? 0 : (hi - Math.min(r, g, b)) / hi; };
const opaqueAt = (p: Pixels, x: number, y: number): boolean => p.rgba[(y * p.w + x) * 4 + 3]! > 40;

// ---------------------------------------------------------------- photos: landmarks

const pairs = (value: unknown): Point[] | null => {
  if (!Array.isArray(value) || value.length < 3) return null;
  const out: Point[] = [];
  for (const item of value) { if (!Array.isArray(item) || typeof item[0] !== "number" || typeof item[1] !== "number" || !Number.isFinite(item[0]) || !Number.isFinite(item[1])) return null; out.push({ x: item[0], y: item[1] }); }
  return out;
};
const boundsOf = (pts: Point[]): Box => { const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; };

function fromLandmarks(marks: FaceLandmarks | null, full: { w: number; h: number }): AutoInputsResult {
  if (!marks) return fail("no_face", AUTO_NO_FACE_LINE);
  const rec = marks as { leftEye?: unknown; rightEye?: unknown; outerLips?: unknown; points?: unknown };
  const points = Array.isArray(rec.points) ? rec.points : null; // the 203-point layout: 0..23 left eye, 24..47 right eye
  const left = pairs(rec.leftEye) ?? pairs(points?.slice(0, 24)), right = pairs(rec.rightEye) ?? pairs(points?.slice(24, 48)), lips = pairs(rec.outerLips);
  if (!left || !right || !lips) return fail("no_face", AUTO_NO_FACE_LINE);
  const all = [...left, ...right, ...lips];
  if (all.some((p) => p.x < -full.w * 0.1 || p.y < -full.h * 0.1 || p.x > full.w * 1.1 || p.y > full.h * 1.1)) return fail("ambiguous", AUTO_AMBIGUOUS_LINE);
  const lb = boundsOf(lips), a = boundsOf(left), b = boundsOf(right);
  if (lb.w <= 1 || a.w <= 1 || b.w <= 1 || lb.y < Math.min(a.y, b.y)) return fail("ambiguous", AUTO_AMBIGUOUS_LINE); // a mouth above the eyes is not a face
  const padX = lb.w * 0.08, padY = Math.max(lb.h * 0.3, lb.w * 0.04);
  return { ok: true, mouthBox: { x: lb.x - padX, y: lb.y - padY, w: lb.w + padX * 2, h: lb.h + padY * 2 }, eyes: [left, right], source: "landmarks", confidence: 0.95 };
}

// ---------------------------------------------------------------- drawn art: vision box

const VisionReply = z.object({
  face_found: z.boolean(),
  mouth: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  eyes: z.array(z.object({ cx: z.number(), cy: z.number(), rx: z.number(), ry: z.number() })).max(4),
});
export const VISION_SCHEMA = {
  name: "face_boxes", strict: true,
  schema: { type: "object", additionalProperties: false, required: ["face_found", "mouth", "eyes"], properties: {
    face_found: { type: "boolean" },
    mouth: { type: "object", additionalProperties: false, required: ["x", "y", "w", "h"], properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } } },
    eyes: { type: "array", items: { type: "object", additionalProperties: false, required: ["cx", "cy", "rx", "ry"], properties: { cx: { type: "number" }, cy: { type: "number" }, rx: { type: "number" }, ry: { type: "number" } } } },
  } },
} as const;
export const VISION_PROMPT = "This is a drawn character on a white background. Find its face. Answer in fractions of the picture width and height, from 0 to 1, measured from the top left. mouth: the box around the mouth line (x and y are the top left corner, w and h the size). eyes: one entry per visible eye, the center (cx, cy) and the half width and half height (rx, ry) of the eye shape. If there is no face, set face_found to false and use zeros.";

type VisionRead = { kind: "no_face" } | { kind: "unusable" } | { kind: "ok"; mouth: Box | null; eyes: Point[][] | null };
/** Reads the structured answer. The mouth and the eyes are validated on their own (a bad mouth does not throw away good eyes); boxes are returned in cutout pixels. */
function readVision(text: string, px: Pixels, full: { w: number; h: number }): VisionRead {
  let parsed: z.infer<typeof VisionReply>;
  try { parsed = VisionReply.parse(JSON.parse(text)); } catch { return { kind: "unusable" }; } // an answer that is not the structure is not an answer: fall to the analysis
  if (!parsed.face_found) return { kind: "no_face" };
  const unit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
  // Every box center must land on the character, not on the background.
  const onArt = (fx: number, fy: number) => { const x = Math.min(px.w - 1, Math.floor(fx * px.w)), y = Math.min(px.h - 1, Math.floor(fy * px.h)); return opaqueAt(px, x, y); };
  const m = parsed.mouth;
  const mouthOk = [m.x, m.y, m.w, m.h].every(unit) && m.w >= 0.02 && m.h > 0 && m.x + m.w <= 1.02 && m.y + m.h <= 1.02 && onArt(m.x + m.w / 2, m.y + m.h / 2);
  const eyes = parsed.eyes.filter((e) => [e.cx, e.cy, e.rx, e.ry].every(unit) && e.rx > 0.004 && e.ry > 0.004 && onArt(e.cx, e.cy));
  const sorted = eyes.slice().sort((p, q) => p.cx - q.cx), pair = sorted.length >= 2 ? [sorted[0]!, sorted[sorted.length - 1]!] : null;
  const eyesOk = !!pair && pair[1]!.cx - pair[0]!.cx >= 0.04;
  return { kind: "ok", mouth: mouthOk ? { x: m.x * full.w, y: m.y * full.h, w: m.w * full.w, h: m.h * full.h } : null, eyes: eyesOk ? pair!.map((e) => ellipse(e.cx * full.w, e.cy * full.h, e.rx * full.w, e.ry * full.h)) : null };
}
const ellipse = (cx: number, cy: number, rx: number, ry: number, n = 12): Point[] => Array.from({ length: n }, (_, i) => ({ x: cx + rx * Math.cos((i / n) * Math.PI * 2), y: cy + ry * Math.sin((i / n) * Math.PI * 2) }));

// ---------------------------------------------------------------- mixing the vision mouth with the eye geometry and the darkest band

/** A drawn mouth is about 1.3 to 2.0 times as wide as the distance between the eye centres (measured on a felt frog, where the vision role drew it about 1.27 times too wide). The vision mouth width is clamped to this range. */
export const MOUTH_WIDTH_RATIO: readonly [number, number] = [1.3, 1.7];
/** The mouth centre may sit this far (in eye distances) from the line midway between the eyes before the box is not trusted. */
export const MOUTH_CENTRE_TOLERANCE = 0.35;
/** The vision box must overlap at least this share of the darkest band (or sit around its vertical centre), or the box was on something else and the band is used alone. */
const MOUTH_BAND_MIN_SHARE = 0.3;
/** The dark band is widened over columns darker than this share of the median lightness (and 120), bridging gaps of up to MOUTH_SOFT_GAP columns, because the lip corners are lighter than the middle of the line. */
const MOUTH_SOFT_DARK = 0.75, MOUTH_SOFT_GAP = 3;
/** Lip margin above and below the dark rows, as a share of their height (a real open mouth is about three times the dark line). */
const MOUTH_BAND_PAD = 1;

const boxOf = (pts: Point[]): Box => boundsOf(pts);
const overlap = (a: Box, b: Box): Box | null => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h); return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null; };

/** The character bounds in cutout pixels. */
const faceBox = (p: Pixels): Box => ({ x: p.bbox.x * p.scale, y: p.bbox.y * p.scale, w: p.bbox.w * p.scale, h: p.bbox.h * p.scale });

/** Validates a vision mouth against the eyes (below them, near their midline) and clamps it: centre onto the eye-midline tolerance, width into the eye-distance ratio, top and bottom inside the face below the eyes. The darkest band is only a sanity check (it must overlap the box, or sit near its vertical centre): it never shrinks the box, because a dark band often stops short of the lip corners. Null means "do not use this box". */
export function tightenMouth(mouth: Box, eyes: Point[][], band: Box | null, face?: Box): Box | null {
  const [a, b] = eyes.map(boxOf) as [Box, Box];
  const ax = a.x + a.w / 2, bx = b.x + b.w / 2, dist = Math.abs(bx - ax), midX = (ax + bx) / 2, eyeBottom = Math.max(a.y + a.h, b.y + b.h);
  if (dist <= 0) return null;
  if (mouth.y + mouth.h / 2 <= eyeBottom) return null; // the mouth must sit below the eyes
  const cx = mouth.x + mouth.w / 2;
  if (Math.abs(cx - midX) > MOUTH_CENTRE_TOLERANCE * dist) return null;
  const w = Math.min(MOUTH_WIDTH_RATIO[1] * dist, Math.max(MOUTH_WIDTH_RATIO[0] * dist, mouth.w));
  const top = Math.max(mouth.y, eyeBottom + 1), bottom = Math.min(mouth.y + mouth.h, face ? face.y + face.h : Infinity);
  if (bottom - top < 2) return null;
  const clamped = { x: cx - w / 2, y: top, w, h: bottom - top };
  if (!band) return clamped;
  const both = overlap(clamped, band), bandMidY = band.y + band.h / 2;
  const near = bandMidY >= clamped.y - clamped.h * 0.5 && bandMidY <= clamped.y + clamped.h * 1.5;
  return (both && both.w * both.h >= MOUTH_BAND_MIN_SHARE * band.w * band.h) || near ? clamped : null;
}

// ---------------------------------------------------------------- drawn art: classical analysis

interface Blob { area: number; box: Box; cx: number; cy: number }
function whiteBlobs(p: Pixels): Blob[] {
  const { w, h, bbox } = p, seen = new Uint8Array(w * h), out: Blob[] = [];
  const white = (x: number, y: number) => opaqueAt(p, x, y) && lumAt(p, x, y) > 190 && satAt(p, x, y) < 0.22;
  const limit = bbox.y + bbox.h * 0.7; // eyes sit in the upper part of the character
  for (let y0 = bbox.y; y0 < limit; y0++) for (let x0 = bbox.x; x0 < bbox.x + bbox.w; x0++) {
    if (seen[y0 * w + x0] || !white(x0, y0)) continue;
    const stack = [y0 * w + x0]; seen[y0 * w + x0] = 1;
    let area = 0, sx = 0, sy = 0, minX = x0, maxX = x0, minY = y0, maxY = y0;
    while (stack.length) {
      const at = stack.pop()!, x = at % w, y = (at - x) / w;
      area++; sx += x; sy += y; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[ny * w + nx] || !white(nx, ny)) continue; seen[ny * w + nx] = 1; stack.push(ny * w + nx); }
    }
    out.push({ area, box: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }, cx: sx / area, cy: sy / area });
  }
  return out;
}

type Failed = Extract<AutoInputsResult, { ok: false }>;
interface ClassicalEyes { a: Blob; b: Blob; score: number; runnerUp: number; eyes: Point[][] }
/** Eyes: large, roundish, low-saturation bright regions; the best pair is level, similar in size and apart. */
function classicalEyes(p: Pixels): ClassicalEyes | Failed {
  const { bbox } = p, artArea = bbox.w * bbox.h, k = p.scale;
  const blobs = whiteBlobs(p).filter((b) => b.area >= artArea * 0.003 && b.area <= artArea * 0.1 && b.area / (b.box.w * b.box.h) > 0.45 && b.box.w / b.box.h < 3 && b.box.h / b.box.w < 3);
  if (blobs.length < 2) return fail(blobs.length ? "ambiguous" : "no_face", blobs.length ? AUTO_AMBIGUOUS_LINE : AUTO_NO_FACE_LINE) as Failed;
  let best: { a: Blob; b: Blob; score: number } | null = null, runnerUp = 0;
  for (let i = 0; i < blobs.length; i++) for (let j = i + 1; j < blobs.length; j++) {
    const a = blobs[i]!.cx < blobs[j]!.cx ? blobs[i]! : blobs[j]!, b = a === blobs[i] ? blobs[j]! : blobs[i]!;
    const size = Math.min(a.area, b.area) / Math.max(a.area, b.area), level = 1 - Math.min(1, Math.abs(a.cy - b.cy) / Math.max(a.box.h, b.box.h)), gap = (b.cx - a.cx) / Math.sqrt(Math.max(a.area, b.area));
    if (size < 0.5 || level < 0.5 || gap < 1.2) continue;
    const score = size * level;
    if (!best || score > best.score) { runnerUp = best?.score ?? 0; best = { a, b, score }; } else if (score > runnerUp) runnerUp = score;
  }
  if (!best) return fail("ambiguous", AUTO_AMBIGUOUS_LINE) as Failed;
  const eyes = [best.a, best.b].map((e) => ellipse((e.box.x + e.box.w / 2) * k, (e.box.y + e.box.h / 2) * k, (e.box.w / 2) * k, (e.box.h / 2) * k));
  return { ...best, runnerUp, eyes };
}

/** Mouth: the darkest horizontal band below the eyes, within the character. Returns the box in cutout pixels and how strong the band was. */
function classicalMouth(p: Pixels, e: ClassicalEyes): { box: Box; peak: number } | Failed {
  const { bbox } = p, k = p.scale, { a, b } = e;
  const eyeBottom = Math.max(a.box.y + a.box.h, b.box.y + b.box.h), spacing = b.cx - a.cx;
  const y0 = Math.ceil(eyeBottom + 1), y1 = bbox.y + bbox.h - 1, x0 = Math.max(bbox.x, Math.floor(a.cx - spacing * 0.6)), x1 = Math.min(bbox.x + bbox.w - 1, Math.ceil(b.cx + spacing * 0.6));
  if (y1 - y0 < 3) return fail("ambiguous", AUTO_AMBIGUOUS_LINE) as Failed;
  const lums: number[] = []; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (opaqueAt(p, x, y)) lums.push(lumAt(p, x, y));
  if (lums.length < 20) return fail("ambiguous", AUTO_AMBIGUOUS_LINE) as Failed;
  lums.sort((u, v) => u - v);
  const median = lums[lums.length >> 1]!, dark = Math.min(median * 0.5, 90);
  const rows: number[] = [], span = (y: number): [number, number] | null => { let lo = -1, hi = -1; for (let x = x0; x <= x1; x++) if (opaqueAt(p, x, y) && lumAt(p, x, y) < dark) { if (lo < 0) lo = x; hi = x; } return lo < 0 ? null : [lo, hi]; };
  let peak = 0, peakY = -1;
  for (let y = y0; y <= y1; y++) { let n = 0; for (let x = x0; x <= x1; x++) if (opaqueAt(p, x, y) && lumAt(p, x, y) < dark) n++; rows.push(n); if (n > peak) { peak = n; peakY = y; } }
  if (peakY < 0 || peak < spacing * 0.5) return fail("no_face", AUTO_NO_FACE_LINE) as Failed;
  let top = peakY, bottom = peakY;
  while (top > y0 && rows[top - 1 - y0]! >= peak * 0.35) top--;
  while (bottom < y1 && rows[bottom + 1 - y0]! >= peak * 0.35) bottom++;
  let lo = x1, hi = x0; for (let y = top; y <= bottom; y++) { const s = span(y); if (s) { if (s[0] < lo) lo = s[0]; if (s[1] > hi) hi = s[1]; } }
  // The lip corners are lighter than the middle of the line: walk outwards over columns that still hold a moderately dark pixel in the band rows (a gap of a few columns is bridged).
  const soft = Math.min(median * MOUTH_SOFT_DARK, 120), colDark = (x: number) => { for (let y = top; y <= bottom; y++) if (opaqueAt(p, x, y) && lumAt(p, x, y) < soft) return true; return false; };
  for (const dir of [-1, 1] as const) { let x = dir < 0 ? lo : hi, gap = 0; for (let c = x + dir; c >= x0 && c <= x1 && gap <= MOUTH_SOFT_GAP; c += dir) { if (colDark(c)) { x = c; gap = 0; } else gap++; } if (dir < 0) lo = x; else hi = x; }
  const width = hi - lo + 1;
  if (width < spacing * 0.5 || bottom - top + 1 > width) return fail("ambiguous", AUTO_AMBIGUOUS_LINE) as Failed; // a mouth is wider than tall
  const padY = Math.max(2, (bottom - top + 1) * MOUTH_BAND_PAD);
  return { box: { x: lo * k, y: (top - padY) * k, w: width * k, h: (bottom - top + 1 + padY * 2) * k }, peak };
}

const classicalConfidence = (e: ClassicalEyes, peak: number) => Math.round((0.35 + 0.25 * e.score + 0.2 * Math.min(1, peak / ((e.b.cx - e.a.cx) * 1.5)) + (e.runnerUp > e.score * 0.98 ? 0 : 0.1)) * 100) / 100;

function fromAnalysis(p: Pixels, notes: string[] = []): AutoInputsResult {
  const eyes = classicalEyes(p);
  if ("ok" in eyes) return eyes;
  const mouth = classicalMouth(p, eyes);
  if ("ok" in mouth) return mouth;
  return { ok: true, mouthBox: mouth.box, eyes: eyes.eyes, source: "classical", confidence: classicalConfidence(eyes, mouth.peak), parts: { eyes: "classical", mouth: "classical" }, ...(notes.length ? { notes } : {}) };
}

/** Drawn art with a vision answer: eyes from the analysis when it finds two plausible eye blobs (vision eye centres measured about 40 px too low on a real frog), the mouth from vision tightened against the eye geometry and the darkest band, the analysis for whatever vision does not give. */
function mixed(p: Pixels, vision: Extract<VisionRead, { kind: "ok" }>): AutoInputsResult {
  const notes: string[] = [];
  const ce = classicalEyes(p), cm = "ok" in ce ? null : classicalMouth(p, ce), band = cm && !("ok" in cm) ? cm : null;
  if ("ok" in ce) { // no two plausible eye blobs: vision's eyes, if it gave two
    if (!vision.eyes || !vision.mouth) return ce; // the analysis failure says why (no face or ambiguous)
    const box = tightenMouth(vision.mouth, vision.eyes, null, faceBox(p));
    if (!box) return fail("ambiguous", AUTO_AMBIGUOUS_LINE);
    return { ok: true, mouthBox: box, eyes: vision.eyes, source: "vision", confidence: 0.8, parts: { eyes: "vision", mouth: "vision" } };
  }
  const eyes = ce.eyes;
  let mouthBox: Box | null = null, mouthSource = "classical";
  if (vision.mouth) {
    mouthBox = tightenMouth(vision.mouth, eyes, band?.box ?? null, faceBox(p));
    if (mouthBox) mouthSource = "vision"; else notes.push("The picture reader's mouth box did not fit the eyes or the dark band, so the dark band was used.");
  } else notes.push("The picture reader gave no usable mouth box, so the dark band was used.");
  if (!mouthBox) { if (!band) return cm as Failed; mouthBox = band.box; }
  const bandConfidence = band ? classicalConfidence(ce, band.peak) : 0.5;
  const sameSource = mouthSource === "classical";
  return { ok: true, mouthBox, eyes, source: sameSource ? "classical" : "mixed", confidence: sameSource ? bandConfidence : Math.round(((bandConfidence + 0.8) / 2) * 100) / 100, parts: { eyes: "classical", mouth: mouthSource }, ...(notes.length ? { notes } : {}) };
}

// ---------------------------------------------------------------- entry points

export async function findMouthAndEyes(cutout: Buffer, kind: AutoInputKind, deps: AutoInputDeps = {}): Promise<AutoInputsResult> {
  const decoded = await decode(cutout);
  if (!decoded) return fail("bad_picture", AUTO_BAD_PICTURE_LINE);
  const { full, px } = decoded;
  if (kind === "photo") {
    if (!deps.landmarks) return fail("unavailable", AUTO_UNAVAILABLE_LINE, true);
    const answer = await deps.landmarks(cutout);
    return answer.kind === "down" ? fail("unavailable", AUTO_UNAVAILABLE_LINE, true) : fromLandmarks(answer.landmarks, full);
  }
  let visionDown = false;
  if (deps.vision) {
    const jpeg = await sharp(cutout, { failOn: "error", limitInputPixels: 40_000_000 }).flatten({ background: "white" }).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    const answer = await deps.vision(jpeg, VISION_PROMPT, VISION_SCHEMA);
    if (answer.kind === "ok") {
      const read = readVision(answer.text, px, full);
      if (read.kind === "no_face") return fail("no_face", AUTO_NO_FACE_LINE); // a clear "no face" ends here
      if (read.kind === "ok") return mixed(px, read);
    } else if (answer.kind === "down") visionDown = true;
  } else visionDown = true;
  if (visionDown && (deps.onVisionDown ?? "wait") === "wait" && deps.vision) return fail("unavailable", AUTO_UNAVAILABLE_LINE, true);
  return fromAnalysis(px, visionDown && deps.vision ? ["The picture reader was not available, so the analysis alone was used."] : []);
}

/** The same lookup, waiting out a transient pause with the maker's backoff (15 s, 30 s, then 60 s, ten minutes in all) instead of failing. A budget that runs out returns the transient failure so the caller stops the job resumable. */
export const AUTO_PAUSE_BACKOFF_S = PACK_PAUSE_BACKOFF_S;
export const AUTO_PAUSE_BUDGET_S = PACK_PAUSE_BUDGET_S;
export async function findMouthAndEyesWaiting(cutout: Buffer, kind: AutoInputKind, deps: AutoInputDeps = {}, wait: { sleep: (ms: number) => Promise<void>; backoffS?: readonly number[]; budgetS?: number; onWait?: (seconds: number) => void } = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }): Promise<AutoInputsResult> {
  const backoff = wait.backoffS ?? AUTO_PAUSE_BACKOFF_S, budget = wait.budgetS ?? AUTO_PAUSE_BUDGET_S;
  let waited = 0, step = 0;
  for (;;) {
    const result = await findMouthAndEyes(cutout, kind, deps);
    if (result.ok || !result.transient || waited >= budget) return result;
    const delay = Math.min(backoff[Math.min(step++, backoff.length - 1)]!, budget - waited);
    wait.onWait?.(delay); await wait.sleep(delay * 1000); waited += delay;
  }
}

// ---------------------------------------------------------------- mark by hand

/** True when the finder could not place the mouth and eyes for certain and the person should mark them: a definite "no face" or "ambiguous". A pause (transient), an unreadable picture and a success are not. */
export const needsMarking = (result: AutoInputsResult): boolean => !result.ok && !result.transient && (result.code === "no_face" || result.code === "ambiguous");

/** The finder to use when the person said the character has no mouth: it answers at once with a definite "no face", so the quick preview speaks with the gentle body pulse and still blinks on any eyes that were marked. */
export const noMouthFinder = async (_cutout: Buffer, _kind: AutoInputKind): Promise<AutoInputsResult> => fail("no_face", AUTO_NO_FACE_LINE);

/** What the marking screen is pre-filled with: either the finder's answer, or its best guess (the eyes it did see, the rest from the middle of the character) with the reason it could not be sure. Boxes are in the cutout's own pixels. */
export type MarkSuggestion =
  | { status: "found"; mouthBox: Box; eyes: Box[]; source: string; confidence: number; width: number; height: number }
  | { status: "needs_marking"; reason: string; mouthBox: Box; eyes: Box[]; width: number; height: number }
  | { status: "bad_picture"; reason: string };

const clampBox = (b: Box, w: number, h: number): Box => { const bw = Math.min(Math.max(8, b.w), w), bh = Math.min(Math.max(8, b.h), h); return { x: Math.min(Math.max(0, b.x), w - bw), y: Math.min(Math.max(0, b.y), h - bh), w: bw, h: bh }; };

/** Sensible starting boxes from the middle of the character: eyes in the upper third at a third and two thirds of its width, the mouth below them. */
function defaultMarks(bbox: Box, w: number, h: number): { mouthBox: Box; eyes: Box[] } {
  const eye = Math.max(12, bbox.w * 0.16), ey = bbox.y + bbox.h * 0.32 - eye / 2;
  return {
    eyes: [bbox.x + bbox.w * 0.33, bbox.x + bbox.w * 0.67].map((cx) => clampBox({ x: cx - eye / 2, y: ey, w: eye, h: eye }, w, h)),
    mouthBox: clampBox({ x: bbox.x + bbox.w * 0.33, y: bbox.y + bbox.h * 0.62, w: bbox.w * 0.34, h: Math.max(12, bbox.h * 0.1) }, w, h),
  };
}

/** The finder for the marking screen: never waits on a pause (the vision role being down just means the analysis alone), asks the vision role at most once, and always returns boxes to start from. */
export async function suggestMarks(cutout: Buffer, deps: AutoInputDeps = {}): Promise<MarkSuggestion> {
  const decoded = await decode(cutout);
  if (!decoded) return { status: "bad_picture", reason: AUTO_BAD_PICTURE_LINE };
  const { full, px } = decoded;
  const result = await findMouthAndEyes(cutout, "stylised", { ...deps, onVisionDown: "classical" });
  const boxes = (pts: Point[][]) => pts.map((p) => clampBox(boundsOf(p), full.w, full.h));
  if (result.ok) return { status: "found", mouthBox: clampBox(result.mouthBox, full.w, full.h), eyes: boxes(result.eyes), source: result.source, confidence: result.confidence, width: full.w, height: full.h };
  if (result.code === "bad_picture") return { status: "bad_picture", reason: result.reason };
  const start = defaultMarks(faceBox(px), full.w, full.h), seen = classicalEyes(px);
  return { status: "needs_marking", reason: result.reason, mouthBox: start.mouthBox, eyes: "ok" in seen ? start.eyes : boxes(seen.eyes), width: full.w, height: full.h };
}
