// COMP-22: the instant pack made end to end by the REAL rig, idle, shapes and encode code (no fakes, no Stack, no model), then read back
// the way the player reads a pack: through the kit's own pack loader and its own head-track geometry, with the idle clip decoded by ffmpeg.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import sharp from "sharp";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { packFolderProblems } from "@/lib/companionPack";
import { findFfmpeg } from "@/lib/ffmpegPath";
import { REAL_INSTANT_DEPS, makeInstantPack, type InstantDeps } from "@/lib/companionRig/instantPack";
import { loopSeamScore } from "@/lib/companionRig/states";

// The kit is a browser package (its types need the DOM), so the backend type check does not follow it: it is loaded by path at run time.
const KIT = new URL("../../frontend/node_modules/@maipai/ui/src/elements/companion-pack/", import.meta.url).pathname;
const { loadPackLayers, setPackIO } = (await import(`${KIT}pack-loader`)) as { loadPackLayers: (pack: unknown, base: string, warn: (m: string) => void) => Promise<{ calm?: unknown; tracks: Record<string, { m: number[][] }> }>; setPackIO: (io: Record<string, unknown>) => () => void };
const { toCanvas, trackAt } = (await import(`${KIT}geometry`)) as { toCanvas: (m: readonly number[], k: number, x: number, y: number, frame: { x0: number; size: number }) => [number, number]; trackAt: (track: readonly (readonly number[])[] | undefined, frame: number) => readonly number[] };

// A synthetic frog drawn here (no real character): green head, two white eyes, a dark mouth line, and a yellow dot above each end of the mouth that
// the test follows from frame to frame.
const W = 640, H = 360, MOUTH = [232, 250, 176, 8], DOTS = [{ x: 275, y: 232 }, { x: 365, y: 232 }] // a wide mouth: its tile reaches past the cheeks;
async function frogPng(): Promise<Uint8Array> {
  const raw = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4, head = ((x - 320) / 120) ** 2 + ((y - 190) / 150) ** 2 < 1;
    const eye = (x - 270) ** 2 + (y - 120) ** 2 < 22 * 22 || (x - 370) ** 2 + (y - 120) ** 2 < 22 * 22, mouth = x > MOUTH[0]! && x < MOUTH[0]! + MOUTH[2]! && y > MOUTH[1]! && y < MOUTH[1]! + MOUTH[3]!;
    const dot = DOTS.some((d) => (x - d.x) ** 2 + (y - d.y) ** 2 < 3.2 * 3.2);
    raw.set(dot ? [255, 235, 0, 255] : mouth ? [60, 20, 30, 255] : eye ? [245, 245, 245, 255] : [70, 160, 60, head ? 255 : 0], o);
  }
  return new Uint8Array(await sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer());
}
const EYES = [[[250, 100], [290, 100], [270, 140]], [[350, 100], [390, 100], [370, 140]]];

/** The yellow dots' centroids in a 480x480 RGB frame, searched in a window around where they should be. */
function dotCentroids(rgb: Buffer, around: { x: number; y: number }[], stride = 480, channels = 3, radius = 12): { x: number; y: number }[] {
  return around.map((c) => {
    let sw = 0, sx = 0, sy = 0;
    for (let y = Math.max(0, Math.round(c.y) - radius); y <= Math.round(c.y) + radius; y++) for (let x = Math.max(0, Math.round(c.x) - radius); x <= Math.round(c.x) + radius; x++) {
      const o = (y * stride + x) * channels, w = Math.max(0, Math.min(rgb[o]!, rgb[o + 1]!) - 110) * (rgb[o + 2]! < 140 ? 1 : 0);
      sw += w; sx += w * x; sy += w * y;
    }
    if (sw === 0) throw new Error(`no yellow dot near ${c.x},${c.y}`);
    return { x: sx / sw, y: sy / sw };
  });
}

let work: string, packDir: string, result: Awaited<ReturnType<typeof makeInstantPack>>, wall = 0;
const ffmpeg = findFfmpeg();

async function make(deps: InstantDeps, dir: string) {
  return makeInstantPack({ id: "frog", name: "Frog", kind: "stylised", cutout: await frogPng(), box: MOUTH, eyes: EYES, faceHeight: 250, outDir: dir }, deps);
}
/** The color half of every idle frame, decoded by ffmpeg: 480x480 RGB, one buffer per frame. */
function decodeIdle(mp4: string): Buffer[] {
  const run = Bun.spawnSync([ffmpeg!, "-v", "error", "-i", mp4, "-vf", "crop=480:480:0:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 300_000_000 });
  expect(run.exitCode).toBe(0);
  const all = Buffer.from(run.stdout), size = 480 * 480 * 3, out: Buffer[] = [];
  for (let i = 0; i + size <= all.length; i += size) out.push(all.subarray(i, i + size));
  return out;
}
const meanDiff = (a: Buffer, b: Buffer): number => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!); return s / a.length; };

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "instant-real-")); packDir = join(work, "pack");
  await make(REAL_INSTANT_DEPS, join(work, "warm")); // warm the image library and the encoder once; the timed run below is the real one
  const t0 = performance.now(); result = await make(REAL_INSTANT_DEPS, packDir); wall = performance.now() - t0;
});
afterAll(() => { rmSync(work, { recursive: true, force: true }); });

/** Loads a pack folder through the player's own loader and measures, over every idle frame, how far the head track puts the mouth from where the decoded frame has it. */
async function followError(dir: string): Promise<{ worst: number; travel: number }> {
  const pack = JSON.parse(readFileSync(join(dir, "pack.json"), "utf8")), local = (url: string) => join(dir, new URL(url).pathname.replace(/^\/pack\//, ""));
  const restore = setPackIO({
    bytes: async (url: string) => new Uint8Array(readFileSync(local(url))),
    raster: async (url: string) => { const { data, info } = await sharp(local(url)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { w: info.width, h: info.height, data: new Uint8ClampedArray(data) }; },
    inflate: async (data: Uint8Array) => new Uint8Array(inflateSync(data)),
  });
  try {
    const loaded = await loadPackLayers(pack, "http://localhost/pack/", (m: string) => { throw new Error(m); });
    expect(loaded.calm).toBeTruthy(); expect(Object.keys(loaded.tracks).length).toBe(5); // one track per clip id: idle1, idle2, listen, think, speak
    const track = loaded.tracks[pack.states.idle[0].id as string]!;
    expect(track.m.length).toBe(72);
    const rest = await sharp(join(dir, "rest.webp")).removeAlpha().raw().toBuffer();
    const a = pack.mouth.anchor as { x: number; y: number; w: number; h: number }, mid = (a.x + a.w / 2) * 480, top = a.y * 480;
    const restDots = [dotCentroids(rest, [{ x: mid - 60, y: top - 24 }], 480, 3, 30)[0]!, dotCentroids(rest, [{ x: mid + 60, y: top - 24 }], 480, 3, 30)[0]!];
    const frames = decodeIdle(join(dir, "clips/idle1.mp4")), frame = { x0: pack.source.x0 as number, size: pack.source.size as number };
    let worst = 0, travel = 0;
    for (let i = 0; i < frames.length; i++) {
      const predicted = restDots.map((d) => { const [x, y] = toCanvas(trackAt(track.m, i), 1, d.x, d.y, frame); return { x, y }; }), seen = dotCentroids(frames[i]!, predicted);
      for (const [k, p] of predicted.entries()) { worst = Math.max(worst, Math.hypot(p.x - seen[k]!.x, p.y - seen[k]!.y)); travel = Math.max(travel, Math.hypot(seen[k]!.x - restDots[k]!.x, seen[k]!.y - restDots[k]!.y)); }
    }
    return { worst, travel };
  } finally { restore(); }
}

describe("COMP-22 the instant pack made by the real code", () => {
  test("the pack is in the existing format, passes the pack check, and takes under 5 s", () => {
    console.log(`instant pack wall ${Math.round(wall)} ms; steps ${JSON.stringify(result.ms)}`);
    expect(wall).toBeLessThan(5000); expect(result.totalMs).toBeLessThan(5000);
    const pack = JSON.parse(readFileSync(join(packDir, "pack.json"), "utf8"));
    expect(packFolderProblems(packDir, pack)).toEqual([]);
    for (const f of ["rest.webp", "mouth/calm/atlas.webp", "mouth/calm/alpha.webp", "mouth/calm/meta.json", "emotion/meta.json", "clips/idle1.mp4", "clips/idle1.track.json", "clips/speak.mp4"]) expect(result.files).toContain(f);
    expect(pack.states.idle[0]).toMatchObject({ fps: 24, frames: 72, encoding: "stacked-alpha-h264" });
    expect(result.notes.join(" ")).not.toContain("head follow"); // the head track was written
  });

  test("the idle clip is a 72 frame stacked-alpha H.264 file ffmpeg decodes, its loop closes, and the character moves", () => {
    const frames = decodeIdle(join(packDir, "clips/idle1.mp4"));
    expect(frames.length).toBe(72);
    const steps = frames.slice(1).map((f, i) => meanDiff(frames[i]!, f)), seam = meanDiff(frames[71]!, frames[0]!);
    const typical = [...steps].sort((a, b) => a - b)[Math.floor(steps.length / 2)]!;
    expect(typical).toBeGreaterThan(0.01); // not a still
    expect(seam).toBeLessThan(typical * 3); expect(seam).toBeLessThan(1); // the step from the last frame back to the first is an ordinary step (plus H.264 noise), not a jump; the biggest ordinary step (a blink) is about 2.4
    expect(meanDiff(frames[0]!, frames[36]!)).toBeGreaterThan(typical);
  });

  test("B to H each differ from A by more than 2 percent of the mouth box and nothing outside the box changes", async () => {
    const meta = JSON.parse(readFileSync(join(packDir, "mouth/calm/meta.json"), "utf8")) as { tw: number; th: number; cols: number; box: number[] };
    const atlas = await sharp(join(packDir, "mouth/calm/atlas.webp")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const tile = (slot: number) => { const col = slot % meta.cols, row = Math.floor(slot / meta.cols), out = Buffer.alloc(meta.tw * meta.th * 4); for (let y = 0; y < meta.th; y++) atlas.data.copy(out, y * meta.tw * 4, ((row * meta.th + y) * atlas.info.width + col * meta.tw) * 4, ((row * meta.th + y) * atlas.info.width + (col + 1) * meta.tw) * 4); return out; };
    // the mouth box in the 480 frame: the pack's own anchor
    const pack = JSON.parse(readFileSync(join(packDir, "pack.json"), "utf8")), a = pack.mouth.anchor as { x: number; y: number; w: number; h: number };
    const bx = Math.round(a.x * 480 - meta.box[0]!), by = Math.round(a.y * 480 - meta.box[1]!), bw = Math.round(a.w * 480), bh = Math.round(a.h * 480);
    const A = tile(0);
    for (let slot = 1; slot < 8; slot++) {
      const d = tile(slot); let inside = 0, outside = 0;
      for (let y = 0; y < meta.th; y++) for (let x = 0; x < meta.tw; x++) {
        const o = (y * meta.tw + x) * 4; if (A[o + 3]! < 250) continue; /* empty space holds no colour worth comparing */ if (Math.abs(d[o]! - A[o]!) + Math.abs(d[o + 1]! - A[o + 1]!) + Math.abs(d[o + 2]! - A[o + 2]!) <= 40) continue;
        if (x >= bx && x < bx + bw && y >= by && y < by + bh) inside++; else outside++;
      }
      expect(inside / (bw * bh)).toBeGreaterThan(0.02); expect(outside / (meta.tw * meta.th)).toBeLessThan(0.002);
    }
  });

  test("the mouth tile's blend mask never paints empty space: outside the character it is near zero, and the colour-sample ring lies inside the character", async () => {
    const meta = JSON.parse(readFileSync(join(packDir, "mouth/calm/meta.json"), "utf8")) as { tw: number; th: number; box: number[] };
    const mask = (await sharp(join(packDir, "mouth/calm/alpha.webp")).raw().toBuffer({ resolveWithObject: true })), ch = mask.info.channels;
    const rest = await sharp(join(packDir, "rest.webp")).ensureAlpha().extract({ left: meta.box[0]!, top: meta.box[1]!, width: meta.tw, height: meta.th }).extractChannel(3).raw().toBuffer();
    let outside = 0, loud = 0, ringOutside = 0, ring = 0, core = 0;
    for (let i = 0; i < meta.tw * meta.th; i++) {
      const v = mask.data[i * ch]!, body = rest[i]!;
      if (body < 8) { outside++; if (v > 8) loud++; }
      if (v < 3) { ring++; if (body < 250) ringOutside++; }
      if (v > 247) core++;
    }
    expect(outside).toBeGreaterThan(0); // the frog's chin and cheeks leave empty corners in the tile, the case that showed as a dark box
    expect(loud).toBe(0); expect(ringOutside).toBe(0); expect(ring).toBeGreaterThan(40); expect(core).toBeGreaterThan(200);
  });

  test("the pack loads through the player's own pack loader, and the mouth tile follows the head in every frame within 1 px", async () => {
    const { worst, travel } = await followError(packDir);
    expect(travel).toBeGreaterThan(1); // the head really moves, so a mouth tile left at the rest position would be off by more than a pixel
    expect(worst).toBeLessThan(1);
    console.log(`mouth follow: worst ${worst.toFixed(3)} px over 72 frames, head travel ${travel.toFixed(2)} px`);
  });

  test("the same check fails without the head track, so it measures the gap it guards", async () => {
    const dir = join(work, "no-track"), r = await make({ ...REAL_INSTANT_DEPS, idleTransforms: undefined }, dir);
    expect(r.notes.join(" ")).toContain("head follow");
    const { worst } = await followError(dir);
    expect(worst).toBeGreaterThan(1);
  });
});

describe("COMP-22 the quick preview's idle loop is the periodic idle preset", () => {
  test("it renders the idle state (no other state asked for) and its loop closes with a seam score of at most 1.2", async () => {
    const asked: Array<Record<string, unknown> | undefined> = [], frames: Buffer[] = [];
    const deps: InstantDeps = { ...REAL_INSTANT_DEPS, renderIdleFrames: (rig, options) => { asked.push(options as Record<string, unknown>); return (async function* () { for await (const f of REAL_INSTANT_DEPS.renderIdleFrames(rig, options)) { frames.push(f); yield f; } })(); } };
    await make(deps, join(work, "seam"));
    expect(asked.length).toBe(1); expect((asked[0] as { state?: string }).state ?? "idle").toBe("idle");
    expect(frames.length).toBe(72);
    expect(loopSeamScore(frames).score).toBeLessThanOrEqual(1.2);
  });
});
