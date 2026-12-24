import sharp from "sharp";
import type { Letter, Viseme } from "./visemes";

/** COMP-22: the talking preview clip. Only the parts of the rig this file reads, so it matches the shared `Rig`. */
export type TalkRig = { frame: { w: number; h: number }; mouth: { box: { x: number; y: number; w: number; h: number } } };
export type TalkDeps = {
  /** The mouth shapes A to H as encoded full-frame pictures (the shapes stage). */
  drawMouthShapes: (rig: TalkRig) => Promise<Record<Letter, Buffer>>;
  /** The idle frame under the mouth for tick `i` (raw RGBA, frame size); a plain copy of the rest shape when absent. */
  idleFrame?: (i: number) => Buffer | Promise<Buffer>;
  fps?: number;
  /** Clip length; the last viseme's time plus a tail when absent. */
  seconds?: number;
};

const REST: Letter = "A";
const TAIL_S = 0.3;

/** One raw RGBA frame per tick: the idle frame with the mouth box replaced by the shape current at that moment (A when nothing is set yet). */
export async function* renderTalkingFrames(rig: TalkRig, visemes: Viseme[], deps: TalkDeps): AsyncGenerator<Buffer> {
  const fps = deps.fps ?? 24, { w, h } = rig.frame;
  const raw = {} as Record<Letter, Buffer>;
  for (const [letter, png] of Object.entries(await deps.drawMouthShapes(rig)) as [Letter, Buffer][]) {
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.width !== w || info.height !== h) throw new Error(`mouth shape ${letter} is ${info.width}x${info.height}, the frame is ${w}x${h}`);
    raw[letter] = data;
  }
  const timeline = [...visemes].sort((a, b) => a.t - b.t);
  const seconds = deps.seconds ?? (timeline.length ? timeline[timeline.length - 1]!.t + TAIL_S : 1);
  const total = Math.max(1, Math.round(seconds * fps));
  const bx = Math.max(0, Math.round(rig.mouth.box.x)), by = Math.max(0, Math.round(rig.mouth.box.y));
  const bw = Math.min(w - bx, Math.round(rig.mouth.box.w)), bh = Math.min(h - by, Math.round(rig.mouth.box.h));
  let cursor = 0;
  for (let i = 0; i < total; i++) {
    const t = i / fps;
    while (cursor + 1 < timeline.length && timeline[cursor + 1]!.t <= t + 1e-9) cursor++;
    const letter = timeline.length && timeline[cursor]!.t <= t + 1e-9 ? timeline[cursor]!.letter : REST;
    const shape = raw[letter] ?? raw[REST];
    if (!shape) throw new Error(`no mouth shape for ${letter}`);
    const out = deps.idleFrame ? Buffer.from(await deps.idleFrame(i)) : Buffer.from(raw[REST]!);
    for (let y = by; y < by + bh; y++) shape.copy(out, (y * w + bx) * 4, (y * w + bx) * 4, (y * w + bx + bw) * 4);
    yield out;
  }
}
