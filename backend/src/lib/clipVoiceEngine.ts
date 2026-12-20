// Voices made from a clip are spoken by whichever clip-capable engine the Stack runs. The Stack says which: an engine's built-in
// voice carries `clips: true` when that engine can speak a copied voice, so a new engine needs no change here.
import type { StackVoice } from "@/lib/stack/types";

/** Engines that could speak a clip before the Stack said so itself; read only from a Stack too old to send `clips`. */
const CLIP_ENGINES_BEFORE_THE_FLAG = ["chatterbox-turbo", "voxcpm2", "voxcpm2-reduced"] as const;

/** The clip-capable engine named by the Stack's own voice list, or null when the live engine cannot speak a clip (Pocket). */
export function liveClipEngine(stackVoices: readonly StackVoice[]): string | null {
  const flagged = stackVoices.find((voice) => voice.clips === true && voice.engine);
  if (flagged) return flagged.engine!;
  return stackVoices.find((voice) => voice.clips === undefined && (CLIP_ENGINES_BEFORE_THE_FLAG as readonly string[]).includes(voice.engine ?? ""))?.engine ?? null;
}
