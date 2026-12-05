// AUDIO-PARITY-01-f (V3, Home half): dub a person's own audio or video clip into another language in a household voice. It is Change voice
// with one step between the transcript and the speech: the transcript is split into sentences, translated by the chat model, and the
// translation passes the same text floor as the transcript. Mute-and-overlay, the voice rules and the adult-only rule are Change voice's.
// Not in this slice (needs the Stack): lip sync to the new speech, and fitting each sentence to its original timing. See data-scratch/away-log.md.
import type { PersonRow } from "@/types";
import { changeVoice, type ChangeVoiceResult } from "@/lib/changeVoice";
import { isKnownLanguage, languageName } from "@/lib/translate/languages";
import { translateItems } from "@/lib/translate/core";
import { hubCompleter } from "@/lib/translate/engine";

/** A transcript as sentences, keeping each sentence's closing mark. Scripts without spaces between sentences (Japanese, Chinese) split after their own full stop. */
export function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?。！？])\s*/u).map((part) => part.trim()).filter(Boolean);
}

export type TranslateDubResult = ChangeVoiceResult extends infer R ? R extends { ok: true } ? R & { language: string } : R : never;

export async function translateDub(actor: PersonRow, input: { file_id: string; language: string; voice?: string }): Promise<TranslateDubResult> {
  const language = input.language.trim();
  if (!isKnownLanguage(language)) return { ok: false, status: 422, line: `I can't dub into "${language.slice(0, 20)}". Pick a language from the list, then try again.` };
  const made = await changeVoice(actor, {
    file_id: input.file_id, ...(input.voice ? { voice: input.voice } : {}),
    rewrite: async (transcript) => {
      const sentences = sentencesOf(transcript);
      const done = await translateItems({ items: sentences, from: "the original language", to: languageName(language) ?? language, kind: "subtitle", completer: hubCompleter() });
      if (done.results.some((line) => line === null)) return { ok: false, status: 503, line: "I couldn't translate that file. Try again in a few minutes." };
      return { ok: true, text: done.results.join(" "), provenance: { change: "translate", language } };
    },
  });
  return (made.ok ? { ...made, language } : made) as TranslateDubResult;
}
