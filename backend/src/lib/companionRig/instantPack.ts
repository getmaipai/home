// COMP-22 (worker 3, pack-deliver): the instant pack. Picture + mouth box + eyes in, a playable pack in the EXISTING pack format out, made by
// code in seconds with no model and no Stack call: rig -> mouth shapes A-H -> procedural idle loop -> assemble -> validate. The caller (the
// pack maker's `instant` stage) art-checks the folder and installs it. The rig, shape, idle and encode functions are the real modules
// (`REAL_INSTANT_DEPS`); `InstantDeps` stays an injection point so tests can pass fakes.
import sharp from "sharp";
import { cpSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PACK_FRAME_PX, cropToPack, headshotFrame, opaqueBox, packPoint, type Dims } from "@/lib/companionPackFrame";
import { packFolderProblems } from "@/lib/companionPack";
import { IDENTITY, LETTERS, addMouthLayer, writeInstantPack, type Affine, type Letter } from "@/lib/companionRig/instantPackFormat";
import { classifyCharacter, speechCueFor, type Classification, type GateResult, type SpeechCue, type Treatment } from "@/lib/companionRig/packStages";
import type { Box, Point, Rig, RigInput } from "@/lib/companionRig/types";
import { buildRig } from "@/lib/companionRig/rig";
import { encodeStackedAlpha, idleTransforms, renderIdleFrames, type EncodeOptions } from "@/lib/companionRig/idle";
import { speakTransformsFor, warpSpeakFrame, type SpeakMotion } from "@/lib/companionRig/speakMotion";
import { drawMouthShapes } from "@/lib/companionRig/shapes";
import { findMouthAndEyes, type AutoInputsResult } from "@/lib/companionRig/autoInputs";
import { makeDir } from "@/lib/classFolders";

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
  /** COMP-23: the face check (the Stack's landmark gate) on the 480 rest picture, used once to tell a photo of a person from a stylised character. Absent: the picture is what the person chose. */
  faceGate?(cutout: Buffer, signal?: AbortSignal): Promise<GateResult>;
}

export interface InstantPackContext {
  id: string; name: string; kind: "photo" | "stylised";
  /** The approved starting picture: an RGBA PNG with a transparent background. */
  cutout: Uint8Array;
  /** Stylised: the mouth box [x, y, w, h] and the eye outlines in the picture's own pixels. Absent: found automatically. */
  box?: number[] | null; eyes?: number[][][] | null; faceHeight?: number | null;
  /** Where the pack folder is written (made fresh). */
  outDir: string; created?: string; signal?: AbortSignal;
  /** `all` (the default) makes everything in one pack: idle loop, mouth shapes. `idle` (COMP-23, the first stage) makes the idle loop and the speak clip only, no mouth layer; the talking stage adds the mouths later. */
  phase?: "all" | "idle";
  /** COMP-23: the person's correction of what the picture is (a wrong photo-human or stylised call). */
  treatAs?: Treatment | null;
  /** The maker-only preview (idle phase): called once with a loop made by the geometric warp alone (no eyelid, gaze or mouth pixels), as soon as it is encoded. It is never written into the pack. */
  onPreview?: (clip: Buffer) => void | Promise<void>;
}
/** The inputs the rig was built from, in the 480 frame, kept on the job so the talking stage can draw the mouths without finding them again. */
export interface InstantRigInputs { mouthBox: Box; eyes: Point[][]; faceHeight: number | null; mouthFound: boolean }
export interface InstantPackResult {
  dir: string; bytes: number; files: string[]; frames: number; notes: string[]; found: string; ms: Record<string, number>; totalMs: number; atlasSlots: number;
  /** COMP-23: what the character was taken for and why, how it speaks, and what the talking stage needs. */
  character: Classification; cue: SpeechCue; inputs: InstantRigInputs;
}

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
/** The 480 frame around the character and the head crop the pack starts from. One definition: the job and the early face lookup (companionRig/findPrefetch.ts) must hand the face tools the very same bytes. */
export async function restFrameOf(cutout: Uint8Array): Promise<{ decoded: { data: Buffer; info: { width: number; height: number } }; source: Dims; frame: ReturnType<typeof headshotFrame>; restPng: Buffer }> {
  const decoded = await sharp(cutout, { limitInputPixels: 40_000_000 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true }).catch(() => { throw new InstantPackError(INSTANT_NO_PICTURE_LINE); });
  const source: Dims = { width: decoded.info.width, height: decoded.info.height };
  const solid = opaqueBox(decoded.data, source.width, source.height);
  if (!solid) throw new InstantPackError(INSTANT_NO_PICTURE_LINE);
  const frame = headshotFrame(solid, source.width, source.height);
  return { decoded, source, frame, restPng: Buffer.from(await cropToPack(cutout, frame, source)) };
}

export async function makeInstantPack(ctx: InstantPackContext, deps: InstantDeps): Promise<InstantPackResult> {
  const ms: Record<string, number> = {}, t0 = clock();
  const step = async <T>(name: string, run: () => Promise<T> | T): Promise<T> => { ctx.signal?.throwIfAborted(); const t = clock(); try { return await run(); } finally { ms[name] = round(clock() - t); } };

  // 1. The 480 frame around the character, and the inputs in that frame.
  const { rest, mouthBox, eyes, found, faceHeight, character, mouthFound } = await step("inputs", async () => {
    const { decoded, source, frame, restPng } = await restFrameOf(ctx.cutout);
    let box = ctx.box && ctx.box.length === 4 ? toBox(frame, source, ctx.box) : null;
    let outlines: Point[][] = (ctx.eyes ?? []).filter((eye) => eye.length >= 3).map((eye) => eye.map((p) => { const [x, y] = packPoint(frame, source, source, p) as [number, number]; return { x, y }; }));
    let how = box ? "marked" : "";
    // COMP-23: what the picture is. The face check runs once, only when it is a photo the person has not corrected.
    const idleOnly = ctx.phase === "idle";
    const gate: GateResult | null = idleOnly && !ctx.treatAs && ctx.kind === "photo" && deps.faceGate ? await deps.faceGate(restPng, ctx.signal) : null;
    const character = classifyCharacter({ asked: ctx.kind, gate, treatAs: ctx.treatAs ?? null });
    const findKind: "photo" | "stylised" = idleOnly ? (character.treatment === "photo_human" ? "photo" : "stylised") : ctx.kind;
    let mouthFound = true;
    if (!box || outlines.length === 0) {
      const auto = deps.findMouthAndEyes ? await deps.findMouthAndEyes(restPng, findKind) : null;
      if (auto?.ok) { box = box ?? auto.mouthBox; if (outlines.length === 0) outlines = auto.eyes; how = how === "marked" ? "marked mouth, found eyes" : `found (${auto.source}, confidence ${Math.round(auto.confidence * 100) / 100})`; }
      else if (idleOnly && box) { how = "marked mouth, eyes not found"; } // a marked mouth is enough: no eyes means no blink
      else if (idleOnly && auto && !auto.transient && (auto.code === "no_face" || auto.code === "ambiguous")) { // nothing usable to find: still animate, speak with a pulse
        box = fallbackMouthBox(decoded.data, source, frame); mouthFound = false; how = `not found (${auto.reason.replace(/[.\s]+$/, "")})`;
      } else if (idleOnly && !deps.findMouthAndEyes) { box = fallbackMouthBox(decoded.data, source, frame); mouthFound = false; how = "not found (no finder)"; }
      else if (!auto) throw new InstantPackError(INSTANT_NO_FACE_LINE);
      else throw new InstantPackError(`${auto.reason.replace(/[.\s]+$/, "")}. ${INSTANT_NO_FACE_LINE}`);
    }
    // A tight crop can leave a found mouth reaching past the frame (a dog's chin, a portrait cropped at the lips). The idle stage keeps the part inside the frame; a mouth that is mostly outside is not a usable one, so the stand-in is used and the character speaks with the pulse.
    if (idleOnly && box && !boxInFrame(box)) {
      const kept = clampBox(box);
      if (kept && kept.w * kept.h >= 0.6 * box.w * box.h) { box = kept; how = `${how} (clamped into the frame)`; }
      else { box = fallbackMouthBox(decoded.data, source, frame); mouthFound = false; how = `not found (the mouth was outside the picture's frame)`; }
    }
    const height = ctx.faceHeight && ctx.faceHeight > 0 ? ctx.faceHeight * (PACK_FRAME_PX / frame.size) : undefined;
    return { rest: restPng, mouthBox: box!, eyes: outlines, found: how, faceHeight: height, character, mouthFound };
  });
  if (mouthBox.x < 0 || mouthBox.y < 0 || mouthBox.x + mouthBox.w > PACK_FRAME_PX + 1 || mouthBox.y + mouthBox.h > PACK_FRAME_PX + 1) throw new InstantPackError(INSTANT_NO_FACE_LINE);
  const cue = ctx.phase === "idle" ? speechCueFor(character.treatment, mouthFound) : "mouth";

  // 2. Rig, mouth shapes, idle loop.
  const rig = await step("rig", () => deps.buildRig({ cutout: rest, mouthBox, eyes, ...(faceHeight ? { faceHeight } : {}) })).catch((e) => { throw e instanceof InstantPackError ? e : failed("the face rig"); });
  const letters = {} as Record<Letter, Uint8Array>;
  if (ctx.phase !== "idle") { // the idle stage makes no mouth shapes; the talking stage draws them
    const shapes = await step("shapes", () => deps.drawMouthShapes(rig)).catch((e) => { throw e instanceof InstantPackError ? e : failed("the mouth shapes"); });
    for (const l of LETTERS) {
      const png = shapes[l]; if (!png) throw failed(`the mouth shape ${l}`);
      letters[l] = await sharp(png).ensureAlpha().resize(PACK_FRAME_PX, PACK_FRAME_PX, { fit: "fill" }).png().toBuffer();
    }
  }
  // The warp-only loop for the maker's "Preview, checking": the same rig with no eyes, so only the head's own motion is drawn. A rig with no eyes already makes exactly that loop, so the real loop is handed over instead.
  const warpOnly = ctx.phase === "idle" && ctx.onPreview && (rig.eyes?.length ?? 0) > 0;
  if (warpOnly) await step("preview", async () => {
    const bare: Buffer[] = [], plain = { ...rig, eyes: [] } as Rig;
    for await (const frame of deps.renderIdleFrames(plain, { seconds: INSTANT_SECONDS, fps: INSTANT_FPS })) { ctx.signal?.throwIfAborted(); bare.push(frame); }
    if (bare.length > 0) await ctx.onPreview!(await deps.encodeStackedAlpha(bare, { width: rig.frame.w, height: rig.frame.h, fps: INSTANT_FPS }));
  }).catch((e) => { if ((e as Error)?.name === "AbortError") throw e; }); // the preview is a courtesy: if it cannot be made, the wait stays as before
  const frames: Buffer[] = [];
  await step("idle", async () => { for await (const frame of deps.renderIdleFrames(rig, { seconds: INSTANT_SECONDS, fps: INSTANT_FPS })) { ctx.signal?.throwIfAborted(); frames.push(frame); } }).catch((e) => { throw e instanceof InstantPackError || (e as Error)?.name === "AbortError" ? e : failed("the idle loop"); });
  if (frames.length === 0) throw failed("the idle loop");
  const mp4 = await step("encode", () => deps.encodeStackedAlpha(frames, { width: rig.frame.w, height: rig.frame.h, fps: INSTANT_FPS })).catch((e) => { throw e instanceof InstantPackError ? e : failed("the idle clip"); });
  if (ctx.phase === "idle" && ctx.onPreview && !warpOnly) await Promise.resolve(ctx.onPreview(mp4)).catch(() => undefined);
  const transforms: Affine[] = deps.idleTransforms ? await step("follow", async () => deps.idleTransforms!(rig, frames.length, { seconds: INSTANT_SECONDS, fps: INSTANT_FPS })).catch((e) => { throw e instanceof InstantPackError ? e : failed("the head track"); }) : frames.map(() => IDENTITY);

  // The speak clip: the idle loop with a gentle nod (a photo human) or a gentle pulse (no mouth to move). A character with drawn mouths speaks over the plain idle loop.
  let speak: { mp4: Uint8Array; transforms: Affine[] } | undefined;
  if (ctx.phase === "idle" && cue !== "mouth") {
    const motion: SpeakMotion = cue === "nod" ? "nod" : "pulse";
    const speakFrames = await step("speak", () => frames.map((f, i) => warpSpeakFrame(rig, f, motion, i / INSTANT_FPS, INSTANT_SECONDS))).catch((e) => { throw e instanceof InstantPackError ? e : failed("the speaking clip"); });
    const speakMp4 = await step("encode_speak", () => deps.encodeStackedAlpha(speakFrames, { width: rig.frame.w, height: rig.frame.h, fps: INSTANT_FPS })).catch((e) => { throw e instanceof InstantPackError ? e : failed("the speaking clip"); });
    speak = { mp4: speakMp4, transforms: speakTransformsFor(rig, transforms, motion, INSTANT_SECONDS, INSTANT_FPS) };
  }

  // 3. Assemble in the pack format, then validate it with the same checks an installed pack gets.
  rmSync(ctx.outDir, { recursive: true, force: true }); makeDir(ctx.outDir, { recursive: true });
  const written = await step("assemble", () => writeInstantPack({ id: ctx.id.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^[^a-z]+/, "c-") || "companion", name: ctx.name || ctx.id, kind: ctx.kind, created: ctx.created ?? new Date().toISOString(), rest, ...(ctx.phase === "idle" ? {} : { letters }), mouthBox: rig.mouth.box, mp4, transforms, ...(speak ? { speak } : {}), frames: frames.length, ...(ctx.phase === "idle" ? { stage: "idle" as const, cue } : {}), dir: ctx.outDir }));
  const problems = await step("validate", () => packFolderProblems(ctx.outDir, JSON.parse(readFileSync(join(ctx.outDir, "pack.json"), "utf8"))));
  if (problems.length) throw Object.assign(new InstantPackError(`The quick preview came out wrong (${problems.slice(0, 2).join(" ")}). Try again.`), { reasons: problems });
  const notes = [...written.notes];
  if (!deps.idleTransforms) notes.push("head follow: the mouth tile stays at the rest mouth while the head bobs (no per-frame head transform was given)");
  if (ctx.phase === "idle" && !mouthFound) notes.push("mouth: none found, so the character speaks with a gentle body pulse instead of a mouth");
  const inputs: InstantRigInputs = { mouthBox: rig.mouth.box, eyes, faceHeight: faceHeight ?? null, mouthFound };
  return { dir: ctx.outDir, bytes: written.bytes, files: written.files, frames: frames.length, notes, found, ms, totalMs: round(clock() - t0), atlasSlots: written.atlasSlots, character, cue, inputs };
}

/** A box for the rig's geometry alone when no mouth was found: the lower middle of the character, never drawn. */
const boxInFrame = (b: Box): boolean => b.x >= 0 && b.y >= 0 && b.x + b.w <= PACK_FRAME_PX + 1 && b.y + b.h <= PACK_FRAME_PX + 1;
/** The part of a box inside the frame, or null when none of it is. */
function clampBox(b: Box): Box | null {
  const x0 = Math.max(0, b.x), y0 = Math.max(0, b.y), x1 = Math.min(PACK_FRAME_PX, b.x + b.w), y1 = Math.min(PACK_FRAME_PX, b.y + b.h);
  return x1 - x0 >= 1 && y1 - y0 >= 1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
function fallbackMouthBox(rgba: Buffer, source: Dims, frame: ReturnType<typeof headshotFrame>): Box {
  const solid = opaqueBox(rgba, source.width, source.height)!;
  const [x0, y0] = packPoint(frame, source, source, [solid.minX, solid.minY]) as [number, number], [x1, y1] = packPoint(frame, source, source, [solid.maxX + 1, solid.maxY + 1]) as [number, number];
  const w = Math.max(8, (x1 - x0) * 0.3), h = Math.max(6, (y1 - y0) * 0.06), top = Math.max(0, y0);
  const x = Math.max(0, Math.min(PACK_FRAME_PX - w, (x0 + x1) / 2 - w / 2)), y = Math.max(0, Math.min(PACK_FRAME_PX - h, top + (Math.min(PACK_FRAME_PX, y1) - top) * 0.42));
  return { x, y, w, h };
}

/**
 * COMP-23, the talking stage for a stylised character with a mouth: copies the installed idle pack, draws the mouth shapes A-H on its rest picture and adds the
 * mouth layer. Only the mouth files and pack.json change, so the idle and speak clips stay exactly as the first stage made them. The caller art-checks and installs.
 */
export interface TalkingLayerContext { id: string; fromDir: string; outDir: string; inputs: InstantRigInputs; signal?: AbortSignal }
export async function makeTalkingLayer(ctx: TalkingLayerContext, deps: Pick<InstantDeps, "buildRig" | "drawMouthShapes">): Promise<{ dir: string; bytes: number; atlasSlots: number; ms: Record<string, number>; totalMs: number }> {
  const ms: Record<string, number> = {}, t0 = clock();
  const step = async <T>(name: string, run: () => Promise<T> | T): Promise<T> => { ctx.signal?.throwIfAborted(); const t = clock(); try { return await run(); } finally { ms[name] = round(clock() - t); } };
  const rest = await step("rest", () => sharp(join(ctx.fromDir, "rest.webp")).ensureAlpha().png().toBuffer());
  const rig = await step("rig", () => deps.buildRig({ cutout: rest, mouthBox: ctx.inputs.mouthBox, eyes: ctx.inputs.eyes, ...(ctx.inputs.faceHeight ? { faceHeight: ctx.inputs.faceHeight } : {}) })).catch((e) => { throw e instanceof InstantPackError ? e : failed("the face rig"); });
  const shapes = await step("shapes", () => deps.drawMouthShapes(rig)).catch((e) => { throw e instanceof InstantPackError ? e : failed("the mouth shapes"); });
  const letters = {} as Record<Letter, Uint8Array>;
  for (const l of LETTERS) {
    const png = shapes[l]; if (!png) throw failed(`the mouth shape ${l}`);
    letters[l] = await sharp(png).ensureAlpha().resize(PACK_FRAME_PX, PACK_FRAME_PX, { fit: "fill" }).png().toBuffer();
  }
  rmSync(ctx.outDir, { recursive: true, force: true }); makeDir(join(ctx.outDir, ".."), { recursive: true });
  cpSync(ctx.fromDir, ctx.outDir, { recursive: true });
  const added = await step("mouth", () => addMouthLayer(ctx.outDir, { rest, letters, mouthBox: ctx.inputs.mouthBox }));
  const problems = await step("validate", () => packFolderProblems(ctx.outDir, JSON.parse(readFileSync(join(ctx.outDir, "pack.json"), "utf8"))));
  if (problems.length) throw Object.assign(new InstantPackError(`The mouth shapes came out wrong (${problems.slice(0, 2).join(" ")}). Try again.`), { reasons: problems });
  return { dir: ctx.outDir, bytes: added.bytes, atlasSlots: added.atlasSlots, ms, totalMs: round(clock() - t0) };
}

/** Measured seconds the quick preview takes on the slowest machine checked (rig 0.3, shapes 1, idle and encode 1, assemble 1, plus the picture check), used for the progress line. */
export const INSTANT_ESTIMATE_SECONDS = 8;

/** The real rig, shape, idle, encode and finder functions the pack maker's instant stage runs. */
export const REAL_INSTANT_DEPS: InstantDeps = { buildRig, drawMouthShapes, renderIdleFrames, encodeStackedAlpha, idleTransforms, findMouthAndEyes };
