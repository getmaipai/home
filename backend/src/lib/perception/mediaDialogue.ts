// PERCEPT-23 (rules I1 and I3): film dialogue is transcribed only while a television or music is heard, for a few seconds, then dropped. Library
// only, nothing calls it yet. Before anything wires this in the following must be settled: which caller feeds it the heard sound and the audio, and
// how the outbound builder is told that these words came off a screen rather than out of the room. Until then the words live in this instance's
// memory alone: no logging, no database, no network. They may reach the outbound builder only as evidence carrying a media screen mark.

/** How long one listening window stays open after a television or music is first heard. */
export const DIALOGUE_LISTEN_MS = 8 * 1000;

/** How long a captured line is kept before it is dropped. */
export const DIALOGUE_KEEP_MS = 60 * 1000;

const MEDIA_SOUND = "music_tv";

export interface MediaDialogueOptions {
  now(): number;
  transcribe(audio: Float32Array): Promise<string>;
}

interface KeptLine {
  text: string;
  at: number;
}

/** Drop lines older than DIALOGUE_KEEP_MS, oldest first. */
function prune(kept: KeptLine[], at: number): void {
  while (kept.length > 0 && at - kept[0]!.at >= DIALOGUE_KEEP_MS) kept.shift();
}

export function createMediaDialogue({ now, transcribe }: MediaDialogueOptions) {
  // Everything lives here and nowhere else: the window state and the words both die with the instance.
  const kept: KeptLine[] = [];
  let lastSound: string | null = null;
  let openedAt: number | null = null;
  let generation = 0;

  return {
    /** Note what was heard. A change to music or television opens a listening window; repeating the same sound leaves the current window alone.
     * Any other sound closes the window and drops every line kept so far. */
    sound(kind: string): void {
      if (kind === MEDIA_SOUND) {
        if (lastSound !== MEDIA_SOUND) openedAt = now();
      } else {
        openedAt = null;
        generation += 1;
        kept.length = 0;
      }
      lastSound = kind;
    },

    /** Transcribe this clip when the window is open, and report whether a line was kept. False when no window is open, when the window has run
     * past DIALOGUE_LISTEN_MS, or when the window closed while the clip was being made. */
    async hear(audio: Float32Array): Promise<boolean> {
      const at = now();
      prune(kept, at);
      if (openedAt === null) return false;
      if (at - openedAt > DIALOGUE_LISTEN_MS) return false;
      const started = generation;
      const text = await transcribe(audio);
      if (generation !== started) return false;
      const done = now();
      prune(kept, done);
      kept.push({ text, at: done });
      return true;
    },

    /** Lines still inside their keep window, oldest first. */
    lines(): string[] {
      prune(kept, now());
      return kept.map((line) => line.text);
    },

    /** Throw away every line kept so far, in flight results included. */
    drop(): void {
      kept.length = 0;
      generation += 1;
    },
  };
}
/** How long after a robot last heard a television or music its room still counts as having one on. */
export const MEDIA_HEARD_MS = 2 * 60 * 1000;

const mediaHeardAt = new Map<string, number>();

/** A robot heard a television or music. Only the time is kept, per device, in memory. */
export function noteMediaSound(deviceId: string, kind: string, at = Date.now()): void {
  if (kind === MEDIA_SOUND) mediaHeardAt.set(deviceId, at);
}

/** Whether this robot's room has a television or music on, so its speech may be listened to for a title. */
export function mediaHeardRecently(deviceId: string, at = Date.now()): boolean {
  const heard = mediaHeardAt.get(deviceId);
  return heard !== undefined && at - heard < MEDIA_HEARD_MS;
}
