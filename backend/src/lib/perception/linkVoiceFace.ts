// PERCEPT-50 (rules I12 and I13): a voice heard at home is linked to a face only when that face was seen speaking it more than once,
// never from a television or a call. Evidence lives in this process's memory only: no database row, no file, no log line.
// A restart forgets every link.

/** One sighting of a voice, with the faces seen moving while it spoke. */
export interface SpeechSeen {
  /** Identifier of the voice that was heard. */
  voice: string;
  /** Faces seen speaking at the same moment. Empty when nobody was visible. */
  speakingFaces: string[];
  /** Where the sound came from: the room itself, a media player, or a call. */
  source: "room" | "media" | "call";
}

/** How many pieces of evidence are kept per voice. Older ones are dropped. */
const EVIDENCE_LIMIT = 10;

/** A face needs at least this many pieces of evidence before it is linked to a voice. */
const MIN_EVIDENCE = 2;

/** A face needs at least this share of a voice's evidence to be linked. */
const SHARE_OF_EVIDENCE = 2 / 3;

/** What is known about one voice: the faces seen speaking it, oldest first. */
interface VoiceLink {
  evidence: string[];
}

/** Everything the robot knows about voices it has heard, keyed by voice. */
export type LinkState = Readonly<Record<string, VoiceLink>>;

/** Start with nothing known about any voice. */
export function newLinkState(): LinkState {
  return {};
}

/** Add one sighting and return a new state. Only a voice heard in the room with exactly one face moving counts as evidence. */
export function observeSpeech(state: LinkState, seen: SpeechSeen): LinkState {
  const prior = state[seen.voice]?.evidence ?? [];
  const evidence = seen.source === "room" && seen.speakingFaces.length === 1 ? [...prior, seen.speakingFaces[0]!] : prior;
  while (evidence.length > EVIDENCE_LIMIT) evidence.shift();
  return { ...state, [seen.voice]: { evidence } };
}

/** The face linked to this voice, or null when the evidence does not point at one face yet. */
export function linkedFace(state: LinkState, voice: string): string | null {
  const evidence = state[voice]?.evidence;
  if (!evidence || evidence.length < MIN_EVIDENCE) return null;
  const counts = new Map<string, number>();
  for (const face of evidence) counts.set(face, (counts.get(face) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [face, count] of counts) {
    if (count > bestCount) {
      best = face;
      bestCount = count;
    }
  }
  if (best === null || bestCount < MIN_EVIDENCE) return null;
  return bestCount / evidence.length >= SHARE_OF_EVIDENCE ? best : null;
}
