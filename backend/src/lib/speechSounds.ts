// SPEECH-STYLE-01 (docs/design/companion-speech-style-2026-10-25.md section 5): the deterministic output floor over every speech sound.
// A master-list entry is reviewed once and a unit test keeps it passing for every band; a household-written entry runs through the same
// floor when the Companions form is saved (rule 10). Nothing here logs an entry (rule 6a): a refusal names the entry's id, never its words.
import type { SpeechStyleLike } from "@maipai/spec/voice/ts/speechSounds.js";
import type { AgeBand } from "@/lib/audience";
import { evaluateReply } from "@/lib/safety";

const BANDS: readonly AgeBand[] = ["child", "teen", "adult"];

/** Bands whose floor refuses this text, empty when it passes everywhere. A sound is judged alone and inside a plain carrier sentence. */
export function floorProblemsForSound(text: string, band: AgeBand): string[] {
  const refused = [text, `${text} that sounds fine.`].some((sample) => evaluateReply({ text: sample, speech: sample }, band).effective.action !== "allow");
  return refused ? [band] : [];
}

/** Plain-sentence refusals for a style's household-written entries, one per entry, empty when every entry passes every band. */
export function floorProblemsForStyle(style: SpeechStyleLike): string[] {
  const out: string[] = [];
  for (const entry of style.custom ?? []) {
    const bands = BANDS.filter((band) => floorProblemsForSound(entry.text, band).length > 0);
    if (bands.length > 0) out.push(`The custom sound "${entry.id}" was not saved because it does not pass the content check for ${bands.join(", ")}. Change its words and save again.`);
  }
  return out;
}
