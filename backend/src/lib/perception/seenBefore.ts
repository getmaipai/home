// PERCEPT-49 (rule I13): a face the robot has met before is known again as the same one, even though it belongs to nobody yet. The
// store lives in this process's memory only: no database row, no file, no log line. A restart forgets every face, and so does time.
import { faceCosine } from "@/lib/pictures/likeness/faces";
import { FACE_MATCH_THRESHOLD } from "@/lib/robotFaces";

/** How long a face is remembered, counted from its first sighting: 30 days. */
export const SEEN_BEFORE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The most faces kept at once. Past this the oldest are dropped. */
const SEEN_BEFORE_LIMIT = 200;

interface SeenEntry {
  id: string;
  /** When this face was first seen, in milliseconds since the epoch. */
  firstSeenAt: number;
  embedding: Float32Array;
}

const entries: SeenEntry[] = [];
let counter = 0;

/** Drop everything first seen more than the TTL ago. Called before every comparison. */
function dropExpired(now: number): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (now - entries[i]!.firstSeenAt > SEEN_BEFORE_TTL_MS) entries.splice(i, 1);
  }
}

/** Look up one face vector among the faces this process has already met. The best entry at or above FACE_MATCH_THRESHOLD is a match;
 * otherwise this face joins the store under a fresh id. */
export function seenBefore(embedding: Float32Array, now = Date.now()): { id: string; seenBefore: boolean } {
  dropExpired(now);
  let best: SeenEntry | null = null;
  for (const entry of entries) {
    const score = faceCosine(embedding, entry.embedding);
    if (score >= FACE_MATCH_THRESHOLD && (best === null || score > faceCosine(embedding, best.embedding))) best = entry;
  }
  if (best) return { id: best.id, seenBefore: true };
  counter++;
  const id = `unnamed-${counter}`;
  entries.push({ id, firstSeenAt: now, embedding });
  while (entries.length > SEEN_BEFORE_LIMIT) entries.shift();
  return { id, seenBefore: false };
}

/** Test seam: forget every face, as a restart would. */
export function __resetSeenBeforeForTests(): void {
  entries.length = 0;
  counter = 0;
}