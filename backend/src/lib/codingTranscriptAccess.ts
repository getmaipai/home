// P3-FO-16: the one definition of who may read a coding transcript outside the Code screen (chat search, Markdown export): an adult whom Code admits now.
// Rule 12 (fourth amendment) limits a workspace transcript to the adult band, so a teen or child with a use:code grant, or an owner demoted with the grant kept, is out.
import { audienceBand } from "@/lib/audience";
import { codingSessionRefusal } from "@/lib/codingSessions";
import type { PersonRow } from "@/types";

export function codingTranscriptReadable(actor: PersonRow): boolean {
  return audienceBand(actor) === "adult" && codingSessionRefusal(actor) === null;
}
/** The adult band alone, for callers that keep the household's own admission copy for an adult whom Code does not admit (coding off, paused). */
export function codingTranscriptAdultBand(actor: PersonRow): boolean {
  return audienceBand(actor) === "adult";
}
