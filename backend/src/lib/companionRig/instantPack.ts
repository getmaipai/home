// COMP-22 (worker 3, pack-deliver): the instant pack. Picture + mouth box + eyes in, a playable pack in the EXISTING pack format out, made by
// code in seconds with no model and no Stack call: rig -> mouth shapes A-H -> procedural idle loop -> assemble -> validate. The caller (the
// pack maker's `instant` stage) art-checks the folder and installs it. The rig, shape, idle and encode functions are the real modules
// (`REAL_INSTANT_DEPS`); `InstantDeps` stays an injection point so tests can pass fakes.
import sharp from "sharp";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PACK_FRAME_PX, cropToPack, headshotFrame, opaqueBox, packPoint, type Dims } from "@/lib/companionPackFrame";
import { packFolderProblems } from "@/lib/companionPack";
import { IDENTITY, LETTERS, writeInstantPack, type Affine, type Letter } from "@/lib/companionRig/instantPackFormat";
import type { Box, Point, Rig, RigInput } from "@/lib/companionRig/types";
import { buildRig } from "@/lib/companionRig/rig";
import { encodeStackedAlpha, idleTransforms, renderIdleFrames, type EncodeOptions } from "@/lib/companionRig/idle";
import { drawMouthShapes } from "@/lib/companionRig/shapes";
import { findMouthAndEyes, type AutoInputsResult } from "@/lib/companionRig/autoInputs";

export { LETTERS };
export type { Letter, Point, Rig, RigInput };

export interface InstantDeps {
  buildRig(input: RigInput): Promise<Rig> | Rig;
  drawMouthShapes(rig: Rig): Promise<Record<Letter, Buffer>>;
  renderIdleFrames(rig: Rig, options?: { seconds?: number; fps?: number }): AsyncGenerator<Buffer>;
  encodeStackedAlpha(frames: Buffer[], options: EncodeOptions): Promise<Buffer>;
  /** The head's transform for each idle frame (rest picture to frame, pixels of the 480 tile), so the mouth tile follows the head. Absent: the mouth tile stays where the rest mouth is. */
  idleTransforms?(rig: Rig, frameCount: number, options?: { seconds?: number; fps?: number }): Promise<Affine[]> | Affine[];
  /** Finds the mouth and eyes when the person has not marked them. */
  findMouthAndEyes?(cutout: Buffer, kind: "photo" | "stylised"): Promise<AutoInputsResult>;
}

export interface InstantPackContext {
  id: string; name: string; kind: "photo" | "stylised";
  /** The approved starting picture: an RGBA PNG with a transparent background. */
  cutout: Uint8Array;
  /** Stylised: the mouth box [x, y, w, h] and the eye outlines in the picture's own pixels. Absent: found automatically. */
  box?: number[] | null; eyes?: number[][][] | null; faceHeight?: number | null;
  /** Where the pack folder is written (made fresh). */
  outDir: string; created?: string; signal?: AbortSignal;
}
export interface InstantPackResult { dir: string; bytes: number; files: string[]; frames: number; notes: string[]; found: string; ms: Record<string, number>; totalMs: number; atlasSlots: number }

/** Seconds of the loop and its frame rate: every idle motion period divides this length, so the loop closes exactly. */
export const INSTANT_SECONDS = 3;
export const INSTANT_FPS = 24;

export class InstantPackError extends Error {
  readonly reasons: string[];
  constructor(line: string) { super(line); this.reasons = [line]; }
}
export const INSTANT_NO_FACE_LINE = "The quick preview could not find the mouth and eyes in this picture. Mark the mouth box and the eyes, or choose a picture where the face is clear, then try again.";
export const INSTANT_NO_PICTURE_LINE = "The quick preview needs a picture with a see-through background. Choose a starting picture and approve it, then try again.";
const failed = (what: string): InstantPackError => new InstantPackError(`The quick preview could not make ${what}. Try again.`);

const clock = (): number => performance.now();
const round = (n: number): number => Math.round(n * 10) / 10;

/** The points of a request as a mouth box in the 480 frame (the box is [x, y, w, h] in the picture's pixels). */
function toBox(frame: ReturnType<typeof headshotFrame>, source: Dims, box: number[]): Box {
  const [x0, y0] = packPoint(frame, source, source, [box[0]!, box[1]!]) as [number, number], [x1, y1] = packPoint(frame, source, source, [box[0]! + box[2]!, box[1]! + box[3]!]) as [number, number];
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

/** The whole instant pack, written to `outDir`. Every step is timed. Throws an InstantPackError with a plain line. */
export async function makeInstantPack(ctx: InstantPackContext, deps: InstantDeps): Promise<InstantPackResult> {
  const ms: Record<string, number> = {}, t0 = clock();
  const step = async <T>(name: string, run: () => Promise<T> | T): Promise<T> => { ctx.signal?.throwIfAborted(); const t = clock(); try { return await run(); } finally { ms[name] = round(clock() - t); } };

  // 1. The 480 frame around the character, and the inputs in that frame.
  const { rest, mouthBox, eyes, found, faceHeight } = await step("inputs", async () => {
    const decoded = await sharp(ctx.cutout, { limitInputPixels: 40_000_000 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true }).catch(() => { throw new InstantPackError(INSTANT_NO_PICTURE_LINE); });
    const source: Dims = { width: decoded.info.width, height: decoded.info.height };
    const solid = opaqueBox(decoded.data, source.width, source.height);
    if (!solid) throw new InstantPackError(INSTANT_NO_PICTURE_LINE);
    const frame = headshotFrame(solid, source.width, source.height);
    const restPng = Buffer.from(await cropToPack(ctx.cutout, frame, source));
    let box = ctx.box && ctx.box.length === 4 ? toBox(frame, source, ctx.box) : null;
    let outlines: Point[][] = (ctx.eyes ?? []).filter((eye) => eye.length >= 3).map((eye) => eye.map((p) => { const [x, y] = packPoint(frame, source, source, p) as [number, number]; return { x, y }; }));
    let how = box ? "marked" : "";
    if (!box || outlines.length === 0) {
      if (!deps.findMouthAndEyes) throw new InstantPackError(INSTANT_NO_FACE_LINE);
      const auto = await deps.findMouthAndEyes(restPng, ctx.kind);
      if (!auto.ok) throw new InstantPackError(`${auto.reason.replace(/[.\s]+$/, "")}. ${INSTANT_NO_FACE_LINE}`);
      box = box ?? auto.mouthBox; if (outlines.length === 0) outlines = auto.eyes; how = box === auto.mouthBox ? `found (${auto.source}, confidence ${Math.round(auto.confidence * 100) / 100})` : "marked mouth, found eyes";
    }
    const height = ctx.faceHeight && ctx.faceHeight > 0 ? ctx.faceHeight * (PACK_FRAME_PX / frame.size) : undefined;
    return { rest: restPng, mouthBox: box, eyes: outlines, found: how, faceHeight: height };
  });
  if (mouthBox.x < 0 || mouthBox.y < 0 || mouthBox.x + mouthBox.w > PACK_FRAME_PX + 1 || mouthBox.y + mouthBox.h > PACK_FRAME_PX + 1) throw new InstantPackError(INSTANT_NO_FACE_LINE);

  // 2. Rig, mouth shapes, idle loop.
  const rig = await step("rig", () => deps.buildRig({ cutout: rest, mouthBox, eyes, ...(faceHeight ? { faceHeight } : {}) })).catch((e) => { throw e instanceof InstantPackError ? e : failed("the face rig"); });
  const shapes = await step("shapes", () => deps.drawMouthShapes(rig)).catch((e) => { throw e instanceof InstantPackError ? e : failed("the mouth shapes"); });
  const letters = {} as Record<Letter, Uint8Array>;
  for (const l of LETTERS) {
    const png = shapes[l]; if (!png) throw failed(`the mouth shape ${l}`);
    letters[l] = await sharp(png).ensureAlpha().resize(PACK_FRAME_PX, PACK_FRAME_PX, { fit: "fill" }).png().toBuffer();
  }
  const frames: Buffer[] = [];
  await step("idle", async () => { for await (const frame of deps.renderIdleFrames(rig, { seconds: INSTANT_SECONDS, fps: INSTANT_FPS })) { ctx.signal?.throwIfAborted(); frames.push(frame); } }).catch((e) => { throw e instanceof InstantPackError || (e as Error)?.name === "AbortError" ? e : failed("the idle loop"); });
  if (frames.length === 0) throw failed("the idle loop");
  const mp4 = await step("encode", () => deps.encodeStackedAlpha(frames, { width: rig.frame.w, height: rig.frame.h, fps: INSTANT_FPS })).catch((e) => { throw e instanceof InstantPackError ? e : failed("the idle clip"); });
  const transforms: Affine[] = deps.idleTransforms ? await step("follow", async () => deps.idleTransforms!(rig, frames.length, { seconds: INSTANT_SECONDS, fps: INSTANT_FPS })).catch((e) => { throw e instanceof InstantPackError ? e : failed("the head track"); }) : frames.map(() => IDENTITY);

  // 3. Assemble in the pack format, then validate it with the same checks an installed pack gets.
  rmSync(ctx.outDir, { recursive: true, force: true }); mkdirSync(ctx.outDir, { recursive: true });
  const written = await step("assemble", () => writeInstantPack({ id: ctx.id.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^[^a-z]+/, "c-") || "companion", name: ctx.name || ctx.id, kind: ctx.kind, created: ctx.created ?? new Date().toISOString(), rest, letters, mouthBox, mp4, transforms, frames: frames.length, dir: ctx.outDir }));
  const problems = await step("validate", () => packFolderProblems(ctx.outDir, JSON.parse(readFileSync(join(ctx.outDir, "pack.json"), "utf8"))));
  if (problems.length) throw Object.assign(new InstantPackError(`The quick preview came out wrong (${problems.slice(0, 2).join(" ")}). Try again.`), { reasons: problems });
  const notes = [...written.notes];
  if (!deps.idleTransforms) notes.push("head follow: the mouth tile stays at the rest mouth while the head bobs (no per-frame head transform was given)");
  return { dir: ctx.outDir, bytes: written.bytes, files: written.files, frames: frames.length, notes, found, ms, totalMs: round(clock() - t0), atlasSlots: written.atlasSlots };
}

/** Measured seconds the quick preview takes on the slowest machine checked (rig 0.3, shapes 1, idle and encode 1, assemble 1, plus the picture check), used for the progress line. */
export const INSTANT_ESTIMATE_SECONDS = 8;

/** The real rig, shape, idle, encode and finder functions the pack maker's instant stage runs. */
export const REAL_INSTANT_DEPS: InstantDeps = { buildRig, drawMouthShapes, renderIdleFrames, encodeStackedAlpha, idleTransforms, findMouthAndEyes };
