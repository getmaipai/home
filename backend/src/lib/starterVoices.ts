// VOICES-02: the starter voices. One catalog pack, `starter-voices`, installed to the Stack by default; the Stack lists each
// voice with `source: "starter"` and an `audience` (`all` or `adult`). Home is only the front end: it never names a model or
// a clip here, it decides who may pick and hear a starter voice. A voice made from a recording (`cloned`) is never offered
// to a child (docs/design/voices-2026-10-18.md section 2.2).
import type { StackVoice } from "@/lib/stack/types";

export const STARTER_VOICES_PACK = "starter-voices";

type Source = StackVoice["source"];

export const isStarterVoice = (voice: { source: Source }): boolean => voice.source === "starter";

/** Sources the person voice picker lists: the engine's presets, the starter pack and voices made from a recording. */
export const isPlayableVoiceSource = (source: Source): boolean => source === "preset" || source === "starter" || source === "cloned";

/** A child hears presets and starter voices not marked adult. Never a voice made from a recording. */
export function childMayHearVoice(voice: Pick<StackVoice, "source" | "audience">): boolean {
  if (voice.source === "preset") return true;
  return voice.source === "starter" && voice.audience !== "adult";
}
