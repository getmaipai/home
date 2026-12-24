import { afterEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTANT_SAMPLE_FRAMES, __setInstantDecodeForTests, displacementOf, instantAssets, isOwnInstantFolder, sampledFrameNumbers } from "./instantCheck";
import { LETTERS, writeInstantPack, type Affine } from "./instantPackFormat";

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "instant-check-")); dirs.push(d); return d; };
afterEach(() => { __setInstantDecodeForTests(null); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const solid = (r: number, g: number, b: number, a = 255) => sharp({ create: { width: 480, height: 480, channels: 4, background: { r, g, b, alpha: a } } }).png().toBuffer();

describe("COMP-22 the instant stage's sampled clip check", () => {
  test("the sampled frames are evenly spaced, deterministic, and always include the first, the last and the largest displacement", () => {
    const disp = Array.from({ length: 72 }, (_, i) => (i === 41 ? 9 : i % 5));
    const a = sampledFrameNumbers(72, disp), b = sampledFrameNumbers(72, disp);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(INSTANT_SAMPLE_FRAMES); expect(a.length).toBeLessThan(10);
    expect(a[0]).toBe(0); expect(a.at(-1)).toBe(71); expect(a).toContain(41);
    const even = sampledFrameNumbers(72, null); expect(even).toEqual([0, 10, 20, 30, 41, 51, 61, 71]);
    expect(sampledFrameNumbers(5, null)).toEqual([0, 1, 2, 3, 4]); // a short clip is checked whole
  });

  test("displacement is the distance from standing still", () => {
    const m: Affine[] = [[1, 0, 0, 0, 1, 0], [1, 0, 3, 0, 1, 4], [1.02, 0, 0, 0, 1, 0]];
    const d = displacementOf(m); expect(d[0]).toBe(0); expect(d[1]).toBeCloseTo(5, 5); expect(d[2]).toBeGreaterThan(1);
  });

  async function pack(dir: string, withMouths: boolean) {
    const rest = await solid(10, 120, 10), letters = Object.fromEntries(await Promise.all(LETTERS.map(async (l, i) => [l, await solid(10 + i * 20, 120, 10)]))) as never;
    const transforms: Affine[] = Array.from({ length: 72 }, (_, i) => [1, 0, i === 30 ? 7 : 0, 0, 1, 0]);
    await writeInstantPack({ id: "frog", name: "Frog", kind: "stylised", created: "2026-01-01T00:00:00Z", rest, ...(withMouths ? { letters } : {}), mouthBox: { x: 200, y: 300, w: 80, h: 30 }, mp4: Buffer.from("idle-clip-bytes"), transforms, frames: 72, speak: { mp4: Buffer.from("speak-clip-bytes"), transforms }, stage: withMouths ? "talking" : "idle", cue: "mouth", dir });
  }

  test("every distinct picture is checked whole, and each distinct clip contributes its sampled frames (identical copies count once)", async () => {
    const dir = tmp(); await pack(dir, true);
    const asked: Array<{ bytes: number; numbers: number[] }> = [];
    __setInstantDecodeForTests(async (mp4, numbers) => { asked.push({ bytes: mp4.length, numbers }); return numbers.map((n) => new Uint8Array([n, mp4.length])); });
    const found = await instantAssets(dir, "The quick preview");
    expect(asked.length).toBe(2); // idle1, idle2, listen, think are one clip; speak is the other
    for (const a of asked) { expect(a.numbers.length).toBeGreaterThanOrEqual(8); expect(a.numbers[0]).toBe(0); expect(a.numbers.at(-1)).toBe(71); expect(a.numbers).toContain(30); }
    const clipAssets = found.assets.filter((x) => /\.mp4$/.test(x.label)); expect(clipAssets.length).toBe(asked.reduce((n, a) => n + a.numbers.length, 0)); expect(clipAssets.length).toBeLessThan(72);
    const shapes = found.assets.filter((x) => /mouth shape [A-H]$/.test(x.label)); expect(shapes.map((x) => x.label.slice(-1)).join("")).toBe("ABCDEFGH");
    for (const s of shapes) expect(s.bytes!.length).toBeGreaterThan(0);
    expect(found.assets.some((x) => /rest\.webp$/.test(x.label) && x.bytes)).toBe(true);
    expect(found.assets.every((x) => x.bytes)).toBe(true);
  });

  test("a clip that cannot be decoded, or has no track to say which frames exist, fails closed (an asset with no bytes)", async () => {
    const dir = tmp(); await pack(dir, false);
    __setInstantDecodeForTests(async () => null);
    expect((await instantAssets(dir, "x")).assets.some((x) => !x.bytes)).toBe(true);
    const bare = tmp(); mkdirSync(join(bare, "clips"), { recursive: true }); writeFileSync(join(bare, "clips", "a.mp4"), "abc");
    expect((await instantAssets(bare, "x")).assets.some((x) => !x.bytes)).toBe(true);
    expect((await instantAssets(join(bare, "missing"), "x")).assets).toEqual([]);
  });

  test("only a folder the instant stage wrote counts as its own", async () => {
    const dir = tmp(); await pack(dir, false); expect(isOwnInstantFolder(dir)).toBe(true);
    const other = tmp(); writeFileSync(join(other, "build-report.json"), JSON.stringify({ maker: "model" })); expect(isOwnInstantFolder(other)).toBe(false);
    expect(isOwnInstantFolder(join(other, "none"))).toBe(false);
  });
});
