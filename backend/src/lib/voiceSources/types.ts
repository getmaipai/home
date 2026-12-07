// VOICES-10: the voice source seam. Every place a browsable voice can come from (a community corpus, a catalog voice package, later the
// engine's own presets) is one `VoiceSource`: it lists its voices in the one `VoiceLibraryEntry` shape (commons spec) and returns a clip's
// audio. The browse, play and pick code reads only that shape, so a new source adds an adapter here, or a descriptor in its catalog package,
// and never touches the browser. Home keeps the household's voice records and the packaged clips; the Stack only renders (design note
// household-voices-2026-10-20.md, decision 1), so the seam lives here beside the pack install and not in the Stack.
import type { z } from "zod";
import type { VoiceLibraryEntry as VoiceLibraryEntrySchema } from "@maipai/spec/gen/ts/voice-library-entry.js";

export type VoiceLibraryEntry = z.infer<typeof VoiceLibraryEntrySchema>;
export interface VoiceClip { bytes: Uint8Array; mediaType: string }

/** A source's refusal, with the HTTP status the sample route answers. */
export class VoiceSourceError extends Error {
  constructor(public readonly status: 400 | 404 | 502 | 503, message: string) { super(message); }
}

export interface VoiceSource {
  /** The prefix of every entry id this source lists (`<id>/<local id>`). */
  readonly id: string;
  /** Every voice the source has now, in the shared shape. `clip.url` is filled in by the hub, so a source leaves it out. A source that cannot list (offline, not installed) throws; the others still list. */
  list(): Promise<VoiceLibraryEntry[]>;
  /** The audio for one of this source's entries, by its full id; null when the source has no such voice. */
  clip(id: string): Promise<VoiceClip | null>;
}
