// COMP-19: "How it talks". One word from the closed list in the spec (vocab/speech-flavors.json), each with a plain example. No free text.
// The chat voice block maps the saved word to one fixed phrase; the household setting chat.companion_tone decides whether it is used.
import { i18n } from "@lingui/core";
import vocab from "@maipai/spec/vocab/speech-flavors.json";
import { ToggleGroup, ToggleGroupItem } from "@maipai/ui/src/ui/toggle-group";

export type SpeechFlavor = keyof typeof vocab.flavors;
export const SPEECH_FLAVOR_DEFAULT = vocab.default as SpeechFlavor;
export const isSpeechFlavor = (value: unknown): value is SpeechFlavor => typeof value === "string" && Object.hasOwn(vocab.flavors, value);

// One row per spec word: its label and its example, both through the catalog. A word added to the spec fails the type check until it is listed here.
const COPY: Record<SpeechFlavor, () => { label: string; example: string }> = {
  plain: () => ({ label: i18n._({ id: "Plain", message: "Plain" }), example: i18n._({ id: "Sure.", message: "Sure." }) }),
  warm: () => ({ label: i18n._({ id: "Warm", message: "Warm" }), example: i18n._({ id: "Glad to.", message: "Glad to." }) }),
  playful: () => ({ label: i18n._({ id: "Playful", message: "Playful" }), example: i18n._({ id: "Ooh, fun.", message: "Ooh, fun." }) }),
  dry: () => ({ label: i18n._({ id: "Dry", message: "Dry" }), example: i18n._({ id: "Noted.", message: "Noted." }) }),
  gentle: () => ({ label: i18n._({ id: "Gentle", message: "Gentle" }), example: i18n._({ id: "Take your time.", message: "Take your time." }) }),
  upbeat: () => ({ label: i18n._({ id: "Upbeat", message: "Upbeat" }), example: i18n._({ id: "Great!", message: "Great!" }) }),
  calm: () => ({ label: i18n._({ id: "Calm", message: "Calm" }), example: i18n._({ id: "All good.", message: "All good." }) }),
  formal: () => ({ label: i18n._({ id: "Formal", message: "Formal" }), example: i18n._({ id: "Certainly.", message: "Certainly." }) }),
};

export function SpeechFlavorPicker({ value, onChange, disabled }: { value: SpeechFlavor; onChange: (next: SpeechFlavor) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-body font-medium">{i18n._({ id: "How it talks", message: "How it talks" })}</p>
      <ToggleGroup type="single" variant="chip" wrap value={value} disabled={disabled} onValueChange={(next) => { if (isSpeechFlavor(next)) onChange(next); }} aria-label={i18n._({ id: "How it talks", message: "How it talks" })}>
        {(Object.keys(vocab.flavors) as SpeechFlavor[]).map((id) => { const copy = COPY[id](); return <ToggleGroupItem key={id} value={id}>{copy.label} <span className="text-muted-foreground [[data-state=on]_&]:text-inherit">{copy.example}</span></ToggleGroupItem>; })}
      </ToggleGroup>
    </div>
  );
}
