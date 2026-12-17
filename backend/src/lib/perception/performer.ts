// PERCEPT-28: performer recall. A face seen on a media screen is matched against the household memory first, then against the cast list of the
// show title. The title travels as words through the outbound query builder; every headshot buffer is dropped once its face vector exists.
import { buildOutboundQuery } from "@/lib/perception/outboundWords";
import { faceCosine } from "@/lib/pictures/likeness/faces";

// 0.45, not the 0.4 of household faces: at 0.4 the bench (scripts/bench/performerFalseName.ts) named 2 of 97 faces that were not in the cast.
export const PERFORMER_THRESHOLD = 0.45;
export const PERFORMER_MARGIN = 0.05;

const MAX_CAST = 30;

export interface PerformerDeps {
  recall(face: Float32Array): { name: string; similarity: number } | null;
  castOf(titleQuery: string): Promise<string[]>;
  headshot(name: string): Promise<Uint8Array | null>;
  faceOf(picture: Uint8Array): Promise<Float32Array | null>;
  remember(name: string, face: Float32Array): void;
  maySearch(): boolean;
}

type Seen = {
  face: Float32Array;
  screen: "media" | "private" | "unsure";
  titleWords: string | null;
};

/** Identify one seen performer: memory first, then the cast of the title, compared at home. Only a clear winner is remembered. */
export async function identifyPerformer(seen: Seen, deps: PerformerDeps): Promise<{ name: string; from: "memory" | "search" } | null> {
  // A private or unsure screen is not evidence about a person, so nothing leaves and nothing is looked up.
  if (seen.screen !== "media") return null;

  const remembered = deps.recall(seen.face);
  if (remembered) return { name: remembered.name, from: "memory" };

  if (!deps.maySearch()) return null;
  if (!seen.titleWords) return null;

  const query = buildOutboundQuery([{ kind: "title", text: seen.titleWords, screen: seen.screen }]);
  if (!query) return null;

  const cast = (await deps.castOf(query)).slice(0, MAX_CAST);
  const scored: Array<{ name: string; similarity: number; face: Float32Array }> = [];
  for (const name of cast) {
    let picture: Uint8Array | null = null;
    let face: Float32Array | null = null;
    try {
      picture = await deps.headshot(name);
      if (picture) face = await deps.faceOf(picture);
    } catch {
      // A name whose headshot cannot be read is simply not a candidate this time.
      face = null;
    } finally {
      picture?.fill(0);
    }
    if (!face) continue;
    scored.push({ name, similarity: faceCosine(face, seen.face), face });
  }
  if (scored.length === 0) return null;

  scored.sort((a, b) => b.similarity - a.similarity);
  const [best, second] = scored as [typeof scored[number], typeof scored[number] | undefined];
  if (best.similarity < PERFORMER_THRESHOLD) return null;
  if (second && best.similarity - second.similarity < PERFORMER_MARGIN) return null;

  deps.remember(best.name, best.face);
  return { name: best.name, from: "search" };
}