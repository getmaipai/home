import { useSyncExternalStore } from "react";
import { i18n } from "@lingui/core";
import type { StatusCardProps } from "@maipai/ui/src/elements/status-card";
import { getDictationProblem, setDictationProblem, subscribeDictationProblem } from "@/lib/voice/dictationProblem";

/** The status card saying what went wrong with the microphone button and what to do, or null. Each composer draws the kit card itself. */
export function useDictationProblemCard(): StatusCardProps | null {
  const line = useSyncExternalStore(subscribeDictationProblem, getDictationProblem);
  if (!line) return null;
  return { kind: "problem", title: i18n._({ id: "That did not work", message: "That did not work" }), line, secondary: { label: i18n._({ id: "Dismiss", message: "Dismiss" }), onSelect: () => setDictationProblem("") } };
}
