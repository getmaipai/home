// WRITE-PROMPT-CHAT-01: the ONE "write it for a person" step shared by POST /api/composer/write and the `write_prompt` chat tool:
// the person's typed words pass `promptCheck`, the chosen cast splits into people and a place, `writePrompt` runs unchanged, and the
// written text passes `promptCheck` again. Callers only differ in how they resolve the cast (ids from the page, names from the model).
import type { PersonRow } from "@/types";
import { writePrompt, type WriterSurface } from "@/lib/media/promptWriter";
import { routeAudience } from "@/lib/pictures/audience";
import { promptCheck } from "@/lib/pictures/promptDoor";
import { promptRefusalLineFor } from "@/lib/pictures/ageCheck";
import type { CastEntry } from "@/lib/cast";

export interface WriteForInput {
  surface: WriterSurface;
  words: string;
  /** Cast entries already resolved and already visible to this person (`listCast`). */
  chosen: CastEntry[];
  look?: string;
  chips?: string[];
  seconds?: number;
  previous?: string;
  another?: boolean;
  /** A place the model named that is not a saved cast entry. */
  placeText?: string;
}
export type WriteForResult = { ok: true; text: string } | { ok: false; status: 422 | 503; code: string; line: string };

export async function writeFor(actor: PersonRow, input: WriteForInput): Promise<WriteForResult> {
  const audience = routeAudience(actor);
  const surface = input.surface === "image" ? "picture" : "clip";
  const refuse = (text: string) => promptCheck(audience, surface, text).refusal;
  const typedRefusal = input.words.trim() ? refuse(input.words) : null;
  if (typedRefusal) return { ok: false, status: 422, code: typedRefusal, line: promptRefusalLineFor(typedRefusal, surface === "picture" ? "picture" : "video", actor, audience.band, input.words, "That can't be made here. Change the words and try again.") };
  const people = input.chosen.filter((e) => e.subject_kind !== "place");
  const place = input.chosen.find((e) => e.subject_kind === "place");
  return writePrompt({
    surface: input.surface, words: input.words, cast: people.map((e) => ({ name: e.name, description: e.locked_description || e.look.description })),
    place: place ? `${place.name}: ${place.locked_description || place.look.description}` : input.placeText, look: input.look, chips: input.chips,
    seconds: input.seconds, previous: input.previous, another: input.another,
  }, { check: refuse });
}
