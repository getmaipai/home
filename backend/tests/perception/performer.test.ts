// PERCEPT-28: performer recall. Memory first, then the cast of the title compared at home; headshot buffers are dropped after use.
import { expect, test } from "bun:test";
import { faceCosine } from "@/lib/pictures/likeness/faces";
import { identifyPerformer, PERFORMER_MARGIN, PERFORMER_THRESHOLD, type PerformerDeps } from "@/lib/perception/performer";

const DIM = 16;
const live = () => Float32Array.from({ length: DIM }, (_, i) => (i === 1 ? 1 : 0));

/** A unit face sitting `angle` degrees away from the live face, so its cosine with the live face is cos(angle). */
function faceFromLive(angle: number): Float32Array {
  const rad = (angle * Math.PI) / 180;
  const face = new Float32Array(DIM);
  face[1] = Math.cos(rad);
  face[7] = Math.sin(rad);
  return face;
}

type Calls = { recall: number; castOf: string[]; headshot: string[]; faceOf: number; remember: Array<[string, Float32Array]>; maySearch: number };
const freshCalls = (): Calls => ({ recall: 0, castOf: [], headshot: [], faceOf: 0, remember: [], maySearch: 0 });

/** Cast members are given by their face vector; headshots come back as bytes that carry the cast index in the first byte. */
function depsFor(calls: Calls, options: { cast?: Array<{ name: string; face: Float32Array }>; remembered?: { name: string; similarity: number } | null; maySearch?: boolean; throwOnHeadshot?: string[] } = {}): PerformerDeps {
  const cast = options.cast ?? [];
  return {
    recall: (face) => { calls.recall += 1; void face; return options.remembered ?? null; },
    castOf: async (query) => { calls.castOf.push(query); return cast.map((entry) => entry.name); },
    headshot: async (name) => {
      calls.headshot.push(name);
      if (options.throwOnHeadshot?.includes(name)) throw new Error("headshot fetch failed");
      const index = cast.findIndex((entry) => entry.name === name);
      if (index === -1) return null;
      const picture = new Uint8Array(4);
      picture[0] = index + 1;
      return picture;
    },
    faceOf: async (picture) => { calls.faceOf += 1; return cast[picture[0]! - 1]!.face; },
    remember: (name, face) => { calls.remember.push([name, face]); },
    maySearch: () => { calls.maySearch += 1; return options.maySearch ?? true; },
  };
}

test("the thresholds are exported numbers", () => {
  expect(PERFORMER_THRESHOLD).toBe(0.45);
  expect(PERFORMER_MARGIN).toBe(0.05);
});

test("a private or unsure screen calls no dependency at all", async () => {
  for (const screen of ["private", "unsure"] as const) {
    const calls = freshCalls();
    const result = await identifyPerformer({ face: live(), screen, titleWords: "Blade Runner 2049" }, depsFor(calls));
    expect(result).toBeNull();
    expect(calls).toEqual({ recall: 0, castOf: [], headshot: [], faceOf: 0, remember: [], maySearch: 0 });
  }
});

test("a remembered performer ends the look without a search", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, { remembered: { name: "Sage Marlow", similarity: 0.9 } });
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "Blade Runner 2049" }, deps)).toEqual({ name: "Sage Marlow", from: "memory" });
  expect(calls.recall).toBe(1);
  expect(calls.castOf).toEqual([]);
  expect(calls.headshot).toEqual([]);
  expect(calls.maySearch).toBe(0);
});

test("no title words means nothing is fetched", async () => {
  for (const titleWords of [null, ""]) {
    const calls = freshCalls();
    const deps = depsFor(calls, { cast: [{ name: "Nova Reed", face: faceFromLive(10) }] });
    expect(await identifyPerformer({ face: live(), screen: "media", titleWords }, deps)).toBeNull();
    expect(calls.recall).toBe(1);
    expect(calls.castOf).toEqual([]);
    expect(calls.headshot).toEqual([]);
  }
});

test("the child and teen gates live inside maySearch", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, { maySearch: false, cast: [{ name: "Nova Reed", face: faceFromLive(10) }] });
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "Blade Runner 2049" }, deps)).toBeNull();
  expect(calls.maySearch).toBe(1);
  expect(calls.castOf).toEqual([]);
  expect(calls.headshot).toEqual([]);
});

test("a title becomes one outbound query before the cast is asked for", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, { cast: [{ name: "Nova Reed", face: faceFromLive(10) }] });
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "Blade Runner 2049" }, deps)).toEqual({ name: "Nova Reed", from: "search" });
  expect(calls.castOf).toEqual(["Blade Runner 2049"]);
  // The live face never travels with the words: only the title text does.
  expect(calls.castOf.every((query) => typeof query === "string")).toBe(true);
});

test("a title that cleans down to nothing yields no query and no cast call", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, { cast: [{ name: "Nova Reed", face: faceFromLive(10) }] });
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "@sage@example.com https://example.com/x" }, deps)).toBeNull();
  expect(calls.castOf).toEqual([]);
});

test("at most 30 cast names are compared", async () => {
  const calls = freshCalls();
  const cast = Array.from({ length: 40 }, (_, i) => ({ name: `Performer ${i}`, face: faceFromLive(i === 0 ? 10 : 40) }));
  const deps = depsFor(calls, { cast });
  const result = await identifyPerformer({ face: live(), screen: "media", titleWords: "Long Cast Show" }, deps);
  expect(calls.headshot).toHaveLength(30);
  expect(calls.headshot).not.toContain("Performer 30");
  expect(result).toEqual({ name: "Performer 0", from: "search" });
});

test("every headshot buffer is zero-filled after its face is made", async () => {
  const pictures: Uint8Array[] = [];
  const cast = [{ name: "Sage Marlow", face: faceFromLive(10) }, { name: "Nova Reed", face: faceFromLive(20) }];
  const deps: PerformerDeps = {
    recall: () => null,
    castOf: async () => cast.map((entry) => entry.name),
    headshot: async (name) => {
      const index = cast.findIndex((entry) => entry.name === name);
      const picture = new Uint8Array(4).fill(index + 1);
      pictures.push(picture);
      return picture;
    },
    faceOf: async (picture) => cast[picture[0]! - 1]!.face,
    remember: () => {},
    maySearch: () => true,
  };
  await identifyPerformer({ face: live(), screen: "media", titleWords: "Buffer Show" }, deps);
  expect(pictures).toHaveLength(2);
  for (const picture of pictures) expect(Array.from(picture)).toEqual([0, 0, 0, 0]);
});

test("a headshot buffer is zero-filled even when faceOf throws", async () => {
  const pictures: Uint8Array[] = [];
  const deps: PerformerDeps = {
    recall: () => null,
    castOf: async () => ["Sage Marlow"],
    headshot: async () => { const picture = new Uint8Array(4).fill(7); pictures.push(picture); return picture; },
    faceOf: async () => { throw new Error("embedder unavailable"); },
    remember: () => {},
    maySearch: () => true,
  };
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "Throw Show" }, deps)).toBeNull();
  expect(pictures).toHaveLength(1);
  expect(Array.from(pictures[0]!)).toEqual([0, 0, 0, 0]);
});

test("a failed headshot skips that name and the rest still run", async () => {
  const calls = freshCalls();
  const deps = depsFor(calls, {
    throwOnHeadshot: ["Sage Marlow"],
    cast: [{ name: "Sage Marlow", face: faceFromLive(5) }, { name: "Nova Reed", face: faceFromLive(10) }],
  });
  const result = await identifyPerformer({ face: live(), screen: "media", titleWords: "Skip Show" }, deps);
  expect(calls.headshot).toEqual(["Sage Marlow", "Nova Reed"]);
  expect(result).toEqual({ name: "Nova Reed", from: "search" });
  expect(calls.remember).toEqual([["Nova Reed", faceFromLive(10)]]);
});

test("a name is returned only when it clears the threshold and beats the runner up by the margin", async () => {
  // Two equally close faces tie, so neither wins on margin.
  const tied = freshCalls();
  const tieCast = [{ name: "Sage Marlow", face: faceFromLive(10) }, { name: "Nova Reed", face: faceFromLive(10) }];
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "Tied Show" }, depsFor(tied, { cast: tieCast }))).toBeNull();
  expect(tied.remember).toEqual([]);

  // A gap smaller than the margin also loses.
  const tight = freshCalls();
  const tightCast = [{ name: "Sage Marlow", face: faceFromLive(10) }, { name: "Nova Reed", face: faceFromLive(15) }];
  expect(faceCosine(faceFromLive(10), live()) - faceCosine(faceFromLive(15), live())).toBeLessThan(PERFORMER_MARGIN);
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "Tight Show" }, depsFor(tight, { cast: tightCast }))).toBeNull();

  // A lone strong match needs no runner up.
  const lone = freshCalls();
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "Lone Show" }, depsFor(lone, { cast: [{ name: "Sage Marlow", face: faceFromLive(10) }] })))
    .toEqual({ name: "Sage Marlow", from: "search" });

  // Below the threshold, even a clear winner is not named.
  const weak = freshCalls();
  const weakCast = [{ name: "Sage Marlow", face: faceFromLive(70) }, { name: "Nova Reed", face: faceFromLive(85) }];
  expect(faceCosine(faceFromLive(70), live())).toBeLessThan(PERFORMER_THRESHOLD);
  expect(await identifyPerformer({ face: live(), screen: "media", titleWords: "Weak Show" }, depsFor(weak, { cast: weakCast }))).toBeNull();
  expect(weak.remember).toEqual([]);
});

test("the remembered face is the headshot face, not the live one", async () => {
  const calls = freshCalls();
  const seenFace = live();
  const sageFace = faceFromLive(10);
  const deps = depsFor(calls, { cast: [{ name: "Sage Marlow", face: sageFace }, { name: "Nova Reed", face: faceFromLive(40) }] });
  expect(await identifyPerformer({ face: seenFace, screen: "media", titleWords: "Remember Show" }, deps)).toEqual({ name: "Sage Marlow", from: "search" });
  expect(calls.remember).toHaveLength(1);
  const [name, rememberedFace] = calls.remember[0]!;
  expect(name).toBe("Sage Marlow");
  expect(faceCosine(rememberedFace, sageFace)).toBe(1);
  expect(faceCosine(rememberedFace, seenFace)).toBeLessThan(1);
});