// MUSIC-SPEC-01: the record shape is the pinned spec's (file.provenance.generation); no prompt, title or lyrics belong in it.
import type { GenerationProvenance } from "@maipai/spec/gen/ts/generation-provenance.js";
import type { StackSong } from "./stack";
export type { GenerationProvenance };
/** Quick sings the hook. Full sings every part. The length follows the words. */
export type SongLength = "quick" | "full";
export type MusicTask = "text2music" | "cover" | "repaint" | "extend" | "remake" | "variation" | "trim" | "fade" | "loudness" | "effect" | "stems" | "score";
export interface MusicRequest {
  /** One plain line the card shows under the title (for example, a restyle that found no words to sing). */ note?: string;
  /** RESTYLE-GENRE-AND-TUNE: the local genre and tune check of a finished restyle (genreCheck.ts). */ genreCheck?: import("./genreCheck").GenreCheck;
  description: string; /** C2: the person's own idea, set only when Home replaced the description with the writer's caption (a list of style descriptors); the card shows it as "You asked". */ asked?: string; lyrics?: string; written_lyrics?: string; title?: string; instrumental: boolean; seconds: number;
  cut?: "asked" | "ceiling"; /** On a stem: the id of the split job that made it, so two splits of one song stay two sets. */ stemsOf?: string; /** On a split of an audio file the person owns: the source is theirs, not a made song. */ ownedFile?: boolean; max_seconds?: number; retried?: boolean; retaken?: boolean; /** The Stack's recipe for the delivered song (seed, engine, model, length, steps); a re-render sends the same seed and length. */ replay?: { task: string; seed: number | null; engine: "base" | "words"; model: string; duration_s: number | null; steps: number | null }; /** The first take kept while the one automatic retake runs: the better by words heard is delivered, the other deleted. */ firstTake?: { stackJob: string; heard: number; /** The first take without its transcript (rule 6a: words as sung are never stored). */ song: StackSong; /** MUSIC-GEN-15: whether the first take's sung words passed the check; a held first take is never the kept one. */ sung?: boolean }; /** The Stack's sung-word check could not hear the song, so it was made once more without the check. */ unchecked?: boolean; /** MUSIC-GEN-22: a teen's or child's song. `lane` is the stricter lane it was made under; `rewritten` says a child's words were made kid-friendly; `gentle` says the fixed gentle song replaced them. Set only by `prepareMinorSong`. */ minor?: { lane: "teen" | "child"; rewritten?: boolean; gentle?: boolean; /** A remake or variation of the minor's own song (design note 18.7 "Edits"); the job names that song as its parent. */ edit?: boolean }; /** MUSIC-GEN-22: a minor's song the Stack could not hear was made once more with the check still asked for; a second failure ends it. */ checkRetried?: boolean;
  /** A sound effect. `takes` ties the up to three jobs one request made; `looped` is false when the host had no audio tool to make the loop seamless. */
  sound?: { loop: boolean; /** MP-07: "sfx" when the Stack sound-effects model makes it; left out for the ACE-Step path. */ engine?: "sfx"; surprise: boolean; /** SOUND-PROMPT-01: the person's own words, set only when the description was expanded. */ asked?: string; looped?: boolean; /** The length asked for when it is under the model's minimum: the sound is made at the minimum and cut to this. */ trimTo?: number; trimmed?: boolean; takes?: { group: string; index: number; total: number } };
  /** A recorded voice job. Script and delivery remain private to this owner's job row. */
  speech?: { script: string; voice: string; voiceName: string; delivery: string; tags: string[]; kind: "preset" | "clip"; note?: string; engine?: "fish-audio-drama-3" | "chatterbox-turbo" };
  score?: { sourceFileId: string; sourceTitle: string; notes: Array<{ start: number; end: number; pitch: number; velocity: number }>; tempoBpm: number; noteCount: number };
  bpm?: number; key?: string; language?: string; quality?: "quick" | "detailed" | "max"; /** TIER-HOME-03: read by the household queue. MUSIC-MAX-01: Max is the engine's XL SFT maker. */ tier?: "standard" | "boost" | "max"; seed?: number; length?: SongLength; /** MP-05: up to three takes of one song request; `group` ties the jobs, `index` is this one (0 first). Each take is its own queue job and its own seed. */ takes?: { group: string; index: number; total: number };
  /** Why a multi-take request ended early: the next take could not start. `took` is how many takes were made, `wanted` how many were asked for. */ takesStopped?: { code: string; took: number; wanted: number };
  from_s?: number; to_s?: number; add_s?: number; at?: "start" | "end"; strength?: number;
  edit?: import("./stack").MusicBody["edit"];
  /** A kept-part mix made from private intermediate stems. */
  parts?: { keep: Array<"vocals" | "drums" | "bass" | "other">; drop: Array<"vocals" | "drums" | "bass" | "other"> };
  /** MP-02: a file effect (ffmpeg in Home, no model) applied to the parent version; see effects.ts. */
  effect?: { change: string; amount?: number; preset?: string; bands?: number[]; compressor?: { threshold_db: number; ratio: number; attack_ms: number; release_ms: number; makeup_db: number }; from_s?: number; to_s?: number };
  /** A voice swap keeps the target's id only; the private reference clip is read from the voice manager at finish time. */
  voiceSwap?: { voiceId: string };
  /** MUSIC-LIKE-01: a made band's first single. The song saved from this job is filed under the band (artist text and made_artist_id). */
  band?: { id: string; name: string };
  /** MUSIC-STUDIO-ALBUM: a track of a made album. The song saved from this job is listed on the album (lib/music/album.ts syncAlbumTracks). */
  album?: { id: string };
  /** MUSIC-ADDMUSIC-RESTART-01: an Add music mix waiting on this instrumental. Kept in the stored request so a restart can still start the mix. */
  pendingMix?: { args: Record<string, unknown>; conversationId: string; turnId: string };
}
export interface MusicJob {
  id: string; personId: string; conversationId: string | null; turnId: string | null; companionId?: string | null; task: MusicTask; request: MusicRequest;
  stackJob: string | null; state: import("./stack").MusicState; stage: string | null; progress: number; etaSeconds: number | null;
  position: number | null; errorCode: string | null; errorLine: string | null; fileId: string | null; parentFileId: string | null;
  coverJobId: string | null; coverFileId: string | null;
  seed: number | null; durationS: number | null; lrc: string | null; /** MUSIC-GEN-20b: JSON of the aligned lines `[{t, text, words:[{t,end,text}]}]` for this version; null until the aligner has run (or when it cannot). */ timedWords?: string | null; chosenAt: string | null;
  createdAt: string; updatedAt: string; temporary: boolean;
}
export const MUSIC_NOTE = "music-gen:";
export function generationOf(note: string | null): GenerationProvenance | null {
  if (!note?.startsWith(MUSIC_NOTE)) return null;
  try { const value = JSON.parse(note.slice(MUSIC_NOTE.length)) as GenerationProvenance; return value && (value.kind === "music" || value.kind === "sound") ? value : null; } catch { return null; }
}
