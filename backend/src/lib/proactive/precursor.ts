// PROACT-04b: the human precursor before a line said to someone who is not already attending. Body first (look up or
// turn), then at most one short vocal lead-in ("hmm,", "hey,", a breath, a name), then the content after a beat. Never a
// chime. Skipped when the person already faces the robot or is mid-conversation, and for urgent safety lines. The kind is
// chosen by code from distance, facing and tier; the exact sound is the companion's. It joins the last-8 memory so one
// precursor never starts two lines in a row, and no kind carries more than a third of a day's lines.
import { pickVariant } from "@/lib/replyVariation";
import type { Tier } from "@/lib/proactive/governor";

export type PrecursorKind = "none" | "breath" | "word" | "name" | "pre_sequence";
export interface PrecursorScene { tier: Tier; facing: boolean; midConversation: boolean; far: boolean; busy: boolean; othersPresent: boolean; crying?: boolean; angry?: boolean; longLine?: boolean; knowsName: boolean }

/** Wait for a look back this long after the body cue before saying a vocal precursor. */
export const LOOK_BACK_WAIT_MS = 2000;
/** The beat between a vocal precursor and the content. */
export const PRECURSOR_BEAT_MS = 400;

export interface PrecursorHistory { lastKinds: readonly PrecursorKind[]; todayKinds: readonly PrecursorKind[] }

/** Which kind to use. `none` means body cue only (or straight to content when `skipAll`). */
export function pickPrecursor(scene: PrecursorScene, history: PrecursorHistory, seed: string): { kind: PrecursorKind; skipAll: boolean } {
  if (scene.tier === 1) return { kind: "none", skipAll: true };
  if (scene.facing || scene.midConversation) return { kind: "none", skipAll: true };
  if (scene.crying || scene.angry) return { kind: "none", skipAll: false };
  let fits: PrecursorKind[] =
    scene.longLine ? ["pre_sequence"]
    : scene.far || scene.othersPresent ? (scene.knowsName ? ["name", "word"] : ["word"])
    : scene.busy ? ["word", "name"]
    : ["breath", "word"];
  if (!scene.knowsName) fits = fits.filter((kind) => kind !== "name");
  if (fits.length === 0) fits = ["word"];
  // Not twice in a row, and not more than a third of today's lines. About a third of the rest use the body only.
  const last = history.lastKinds[0];
  const limit = Math.max(1, Math.floor((history.todayKinds.length + 1) / 3));
  const allowed = fits.filter((kind) => kind !== last && history.todayKinds.filter((k) => k === kind).length < limit);
  if (allowed.length === 0) return { kind: "none", skipAll: false };
  const roll = pickVariant(seed, "proactive.precursor", ["v", "v", "b"]);
  return roll === "b" ? { kind: "none", skipAll: false } : { kind: allowed[0]!, skipAll: false };
}

/** The companion's own sound for a kind goes in its prompt; this is only the plain fallback and the shape the writer is told. */
export const PRECURSOR_GUIDE: Readonly<Record<Exclude<PrecursorKind, "none">, string>> = {
  breath: "Start with a soft breath or a quiet 'mm' as its own short phrase.",
  word: "Start with one light word such as a soft 'hey' or 'oh', in your own voice, then a comma.",
  name: "Start with their name and a beat.",
  pre_sequence: "Start with a short pre-question such as asking whether they have a second.",
};
