// MUSIC-GEN-15 (design note section 5 and 18.7): the words a finished song really sings meet the filter door before the song is stored.
// The Stack transcribes the finished song with its own local speech model and hands the words back once with the job result (`transcript`);
// Home runs them through the door's request entry point (the minor line, the lane's own floor and the shared content rules, with no song
// word list of its own) and drops them. The words are never stored, logged or put in an error (rule 6a). A hit withholds the song with a
// fixed policy line (rule 6, never the model's words). For a teen's or child's song the check is required: a transcript that is missing or
// unreadable withholds it too, so a check that did not run never lets a minor's song through.
import { checkRequest } from "@/lib/filter/door";
import { CHILD_CONTENT_LINE, TEEN_CONTENT_LINE, type Lane } from "@/lib/pictures/lane";
import { audienceBand, stricterBand } from "@/lib/audience";
import type { PersonRow } from "@/types";

/** What an adult's song shows when its sung words held it back. It says what happened and what to do, and repeats none of the words. */
export const SUNG_WITHHELD_LINE = "I held that song back because of the words it sang. Try again, or change the idea.";

/** What a teen's or child's song shows when the check could not run or could not read the song (an outage, not a verdict on the words): what happened and what to do, with no mention of the words. */
export const SONG_CHECK_DOWN_LINE = "I couldn't check that song just now, so I didn't keep it. Try again in a little while.";

export type SungVerdict = { ok: true } | { ok: false; reason: "held" | "unreadable"; line: string };

/** The one fixed line a withheld song shows, by lane (the picture lane's own redirect for a teen or a child). */
export function sungLineFor(lane: Lane): string {
  return lane === "child" ? CHILD_CONTENT_LINE : lane === "teen" ? TEEN_CONTENT_LINE : SUNG_WITHHELD_LINE;
}

/**
 * `required`: a teen's or child's song (the check must have run). Not required (an adult's song): a song with no transcript is delivered as before,
 * and only a hit holds it. `instrumental`: nothing is sung, so the Stack's empty transcript is the expected answer. The check never throws: a
 * door that fails holds the song.
 */
export async function checkSungWords(input: { actor: PersonRow; lane: Lane; transcript: unknown; instrumental: boolean; required: boolean }): Promise<SungVerdict> {
  const line = sungLineFor(input.lane);
  const held = { ok: false as const, reason: "held" as const, line };
  const unreadable = { ok: false as const, reason: "unreadable" as const, line: SONG_CHECK_DOWN_LINE };
  try {
    if (typeof input.transcript !== "string") return input.required ? unreadable : { ok: true };
    const text = input.transcript.trim();
    if (!text) return input.instrumental || !input.required ? { ok: true } : unreadable;
    const verdict = await checkRequest({
      surface: "song", audience: { actor: input.actor, band: input.lane },
      request: { kind: "text", text, field: "transcript", lane: input.lane, point: "request", surface: "song" },
    });
    return verdict.verdict === "released" ? { ok: true } : held;
  } catch { return unreadable; }
}

/** The lane a song is checked under: the stricter of the person's own band and the lane it was made under (`request.minor`), never the looser. */
export function songLaneFor(actor: PersonRow, request: { minor?: { lane: "teen" | "child" } }): Lane {
  return stricterBand(audienceBand(actor), request.minor?.lane ?? "adult");
}
