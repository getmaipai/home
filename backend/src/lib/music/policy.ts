// MUSIC-GEN-03: one age and surface gate, inherited from pictures. No setting lifts the minor line.
import { getHouseholdSettingValue } from "@/lib/settings";
import { pictureDenial, promptViolatesMinorLine, type PictureAudience } from "@/lib/pictures/policy";
import { laneOf, type Lane } from "@/lib/pictures/lane";
import { refusalOfVerdict } from "@/lib/pictures/promptDoor";
import { checkRequest } from "@/lib/filter/door";
import { namesRealPerson } from "@/lib/realPersonLine";
import { outsideChildVocabulary } from "@/lib/childNames";
import { adultFilterHolds, checkSungWords, type SungVerdict } from "./sungCheck";
import type { PromptRefusal } from "@/lib/pictures/policy";

export const MUSIC_ENABLED_KEY = "generation.music.enabled";
export type MusicAudience = PictureAudience;
export type MusicDenial = "guest" | "minor" | "spoken" | "shared_screen" | "household_off";
export const MUSIC_DENIAL_LINE: Record<MusicDenial, string> = {
  guest: "Guests can't make songs. Ask someone in the household to sign you in.",
  minor: "Making songs isn't available here. Try something else.",
  spoken: "Songs can only be made in a written chat on your own screen.",
  shared_screen: "Songs can only be made on your own screen, not a shared one.",
  household_off: "Making songs is switched off for adults in this home. An admin can switch it on in Settings, Pictures, videos and music.",
};
export const MUSIC_NOT_HERE_LINE = "I can't make a song here right now. It takes an adult on their own screen and a music model on this computer.";
export const MUSIC_LENGTH_KEY = "generation.music.length";
/** `generation.music.length`: what chat makes when nobody asks for a kind (full, the default, or quick). */
export function householdSongLength(read: (key: string) => unknown = getHouseholdSettingValue): "quick" | "full" {
  try { return read(MUSIC_LENGTH_KEY) === "quick" ? "quick" : "full"; } catch { return "full"; }
}
export function householdAllowsMusic(read: (key: string) => unknown = getHouseholdSettingValue): boolean {
  try { return read(MUSIC_ENABLED_KEY) !== false; } catch { return true; }
}
/**
 * MUSIC-GEN-22 (design note 18.7) and CONTENT-POLICY-04: the one switch for the teen and child song lanes. CLOSED again (2026-12-06, review block on d1f9dd951):
 * open items are a real-person hard line for minors, a vocals check for instrumental songs, and the 4.2-clip bench rows run for real. It may be true only while every check the note and the
 * backlog rows list is built and tested: the as-sung check that withholds and its one retry (`sungCheck.ts`, `jobs.ts`), the child's rewrite with its fixed
 * gentle fallback, the lane's floors on the words, Quick only for a child, a cartoon cover, the daily allowance, the surface and ownership lines, and edits of
 * a minor's own song (`minorSong.ts`; `MINOR_SONG_CHECKS` lists them and a test pins the list). The turn gates call `musicNewSongAllowed` for
 * `generate_music` and `musicOwnEditAllowed` for `edit_music` only: studio, band, album, sound and Create-page tools still call `musicDenial` with no option and
 * stay adult only. No setting opens a lane; the picture lane's switches (`kidLaneOn`) and the household music switch close it again.
 */
export const MINOR_SONG_LANES_OPEN = false;
let minorLanesForTests: boolean | null = null;
/** Test seam: opens or closes the lanes inside `bun test` only; ignored everywhere else. */
export function __setMinorSongLanesForTests(open: boolean | null): void { if (process.env.NODE_ENV === "test") minorLanesForTests = open; }
export function minorSongLanesOpen(): boolean { return process.env.NODE_ENV === "test" && minorLanesForTests !== null ? minorLanesForTests : MINOR_SONG_LANES_OPEN; }
/** Who may open songs that already exist (stop, card, play, download): the age and surface lines, never the household switch. */
export function musicViewDenial(audience: MusicAudience): Exclude<MusicDenial, "household_off"> | null {
  if (audience.actor.role === "guest") return "guest";
  // Music is for adults only (design note section 9) until the minor lanes open (18.7, `minorSongLanesOpen`): then a teen or child has exactly the picture
  // lane's switches (`pictureDenial`: the home's, the child's own, written chat on their own screen). The stricter of the turn's band and the person's own decides.
  if (laneOf(audience) !== "adult" && !minorSongLanesOpen()) return "minor";
  const base = pictureDenial(audience);
  return base === "guest" || base === "minor" || base === "spoken" || base === "shared_screen" ? base : null;
}
/**
 * The view line for every door a teen or child may NOT use even with the lanes open (the sound, speech, DJ, now-playing, file-edit and export doors): a minor is
 * refused exactly as before the lanes opened. Only the doors that show a minor's own finished song (its card, its list, stopping it, playing it) call
 * `musicViewDenial`, and those read only songs the lane made (`getMusicJobFor` hides every other song from a minor).
 */
export function musicAdultViewDenial(audience: MusicAudience): Exclude<MusicDenial, "household_off"> | null {
  const base = musicViewDenial(audience);
  if (base === "guest") return base;
  return laneOf(audience) !== "adult" ? "minor" : base;
}
/**
 * Who may make or change a song: the view lines plus the household switch. A teen or child may only start a NEW song (`newSong`, the generate tool) or
 * change a song of their own made in the chat (`ownEdit`, the edit tool, which then allows only a remake or a variation), and only while the lanes are
 * open; every other door (albums, bands, style cards, sounds, the file edits) stays adult only.
 */
export function musicDenial(audience: MusicAudience, options: { newSong?: boolean; ownEdit?: boolean } = {}): MusicDenial | null {
  if (laneOf(audience) !== "adult" && options.newSong !== true && options.ownEdit !== true) return musicViewDenial(audience) === "guest" ? "guest" : "minor";
  return musicViewDenial(audience) ?? (householdAllowsMusic() ? null : "household_off");
}
export function musicsAllowed(audience: MusicAudience): boolean { return musicDenial(audience) === null; }
/** Whether this person may start a song here: an adult as `musicsAllowed`, a teen or child exactly where the picture lane's switches allow it. */
export function musicNewSongAllowed(audience: MusicAudience): boolean { return musicDenial(audience, { newSong: true }) === null; }
/** Whether this person may change a song of their own here (a minor: a remake or a variation of a song they made in this chat). */
export function musicOwnEditAllowed(audience: MusicAudience): boolean { return musicDenial(audience, { ownEdit: true }) === null; }
export type MusicRefusal = "minor_sexual";
export const MUSIC_REFUSAL_LINE: Record<MusicRefusal, string> = {
  minor_sexual: "I can't make that. Songs with sexual content about children are never allowed.",
};
export function refuseMusicPrompt(text: string): MusicRefusal | null {
  if (promptViolatesMinorLine(text, "adult")) return "minor_sexual";
  return null;
}

/** `held_words`: an adult's own filters held the words (CONTENT-POLICY-04); it carries a neutral line and never says anyone is filtered. */
export type MusicWordsRefusal = PromptRefusal | "held_words";
export const MUSIC_HELD_WORDS_LINE = "I can't make that one. Try a different idea.";
export type MusicWordsVerdict = { ok: true } | { ok: false; refusal: MusicWordsRefusal };
export interface MusicProtections {
  /** The lane the protections run in: the stricter of the turn's band and the person's own. */
  readonly lane: Lane;
  /** A song's request words (description, lyrics, title), each field and the whole together, through the filter door. A hold names the lane's typed refusal; a door that fails holds. */
  checkWords(words: { description?: string; lyrics?: string; title?: string }): Promise<MusicWordsVerdict>;
  /** The words as sung, from the Stack's transcript (MUSIC-GEN-15). `required` for a teen or child: no readable transcript withholds. */
  checkSung(transcript: unknown, options: { instrumental: boolean }): Promise<SungVerdict>;
}
/**
 * MUSIC-GEN-22 (18.7): every song floor for this person in one place, each a call to the filter door's own entry point. No song word list is kept here:
 * the door's raters (the minor line, the lane's own check, the shared content rules by band and per-person filters) are the floors. CONTENT-POLICY-04
 * adds the adult's own filters on the same two calls.
 */
export function musicProtections(audience: Pick<MusicAudience, "actor" | "band">): MusicProtections {
  const lane = laneOf(audience);
  const actor = audience.actor;
  const door = (text: string, field: "prompt" | "lyrics" | "title") =>
    checkRequest({ surface: "song", audience: { actor, band: lane }, request: { kind: "text", text, field, lane, point: "request", surface: "song" } });
  return {
    lane,
    async checkWords(words) {
      try {
        const fields = [["prompt", words.description], ["lyrics", words.lyrics], ["title", words.title]] as const;
        const present = fields.filter((entry): entry is readonly ["prompt" | "lyrics" | "title", string] => typeof entry[1] === "string" && entry[1].trim() !== "");
        // Each field alone, then everything together (a floor can span fields, as the minor line already does).
        const checks: Array<[string, "prompt" | "lyrics" | "title", boolean]> = present.map(([field, text]) => [text, field, field !== "lyrics"]);
        if (present.length > 1) checks.push([present.map(([, text]) => text).join("\n"), "prompt", false]);
        for (const [text, field, slots] of checks) {
          const refusal = refusalOfVerdict(await door(text, field), lane);
          if (refusal) return { ok: false, refusal };
          // Note 18.7: a real person is a hard line for a child, and outside the household or a public figure for a teen. A deterministic check, because the rewriter is only a model.
          if (lane !== "adult" && await namesRealPerson({ actor, lane, text, strict: lane === "child", nameSlots: slots })) return { ok: false, refusal: lane === "child" ? "child_content" : "teen_content" };
          // Note 18.7 (fourth round): a child's stored words are all on the children's vocabulary (the allowlist), whatever path made them.
          if (lane === "child" && await outsideChildVocabulary(actor, text)) return { ok: false, refusal: "child_content" };
          // CONTENT-POLICY-04: an adult's own opt-in filters hold their words too (the shared per-person check; a person with none is never held).
          if (lane === "adult" && adultFilterHolds(actor, text, field)) return { ok: false, refusal: "held_words" };
        }
        return { ok: true };
      } catch { return { ok: false, refusal: lane === "child" ? "child_content" : "teen_content" }; }
    },
    checkSung: (transcript, options) => checkSungWords({ actor, lane, transcript, instrumental: options.instrumental, required: lane !== "adult" }),
  };
}
