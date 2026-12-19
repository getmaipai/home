// PERCEPT-27 (rules I2 and I5): logo memory. A logo is remembered as words and a vector, searched by words only through the outbound query
// builder, and compared at home on this machine. The picture is never kept. The caller owns the child and teen search gates; nothing calls
// this yet.
import { ThingRecord } from "@maipai/spec/gen/ts/thing-record.js";
import { buildOutboundQuery } from "@/lib/perception/outboundWords";
import { cosine, MARK_FACT, recallThing, rememberThing, THING_MATCH_THRESHOLD, type ThingFingerprint } from "@/lib/perception/thingMemory";

export interface LogoDeps {
  search(query: string): Promise<Array<{ brand: string; fingerprint: ThingFingerprint }>>;
}

type Seen = {
  /** PERCEPT-62: the companion a logo is remembered for and recalled by. */
  companion: string | null;
  fingerprint: ThingFingerprint;
  words: string[];
  screen?: "media" | "private" | "unsure";
  source: string;
  at: string;
};

/** True when both fingerprints live in the same embedding space and are close enough to count as the same logo. */
function matches(a: ThingFingerprint, b: ThingFingerprint): boolean {
  if (a.model_id !== b.model_id || a.model_sha256 !== b.model_sha256 || a.dim !== b.dim) return false;
  return cosine(a.embedding, b.embedding) >= THING_MATCH_THRESHOLD;
}

/** Identify one seen logo: memory first, then a words-only search whose candidates are compared at home. Only a match is remembered. */
export async function identifyLogo(seen: Seen, deps: LogoDeps): Promise<{ brand: string | null; from: "memory" | "search" } | null> {
  const remembered = recallThing(seen.companion, seen.fingerprint.embedding, seen.fingerprint.model_id, seen.fingerprint.model_sha256, "logo");
  if (remembered) return { brand: remembered.brand, from: "memory" };

  const query = buildOutboundQuery(seen.words.map((text) => ({ kind: "logo_text" as const, text, screen: seen.screen })));
  if (!query) return null;

  const candidates = await deps.search(query);
  let best: { brand: string; fingerprint: ThingFingerprint } | null = null;
  let bestScore = -1;
  for (const candidate of candidates) {
    if (!matches(candidate.fingerprint, seen.fingerprint)) continue;
    const score = cosine(candidate.fingerprint.embedding, seen.fingerprint.embedding);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  if (!best) return null;

  rememberThing({ companion: seen.companion, kind: "logo", brand: best.brand, source: seen.source, at: seen.at, fingerprint: best.fingerprint });
  return { brand: best.brand, from: "search" };
}

/** Teach a logo its name. The picture bytes are overwritten with zeros once the fingerprint is made, also when it throws or memory is off. */
export async function teachLogo(
  input: { companion: string | null; name: string; picture: Uint8Array; source: string; at: string; shape?: string | null },
  fingerprint: (picture: Uint8Array) => Promise<ThingFingerprint>,
): Promise<ThingRecord | null> {
  let fp: ThingFingerprint;
  try {
    fp = await fingerprint(input.picture);
  } finally {
    input.picture.fill(0);
  }
  return rememberThing({ companion: input.companion, kind: "logo", brand: input.name, source: input.source, at: input.at, fingerprint: fp, facts: input.shape ? [`${MARK_FACT}${input.shape}`] : [] });
}
