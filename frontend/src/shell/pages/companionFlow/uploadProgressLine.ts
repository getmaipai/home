import { i18n } from "@lingui/core";
import type { CompanionUploadProgress } from "@/lib/api";

/** The status line while a photo is being cut out: the real recent time of a picture this size, "waiting for the computer" when the Stack holds it in its queue, and "still" once it runs past that time. Null when Home reports nothing (an older Home answers {}), so the caller keeps its plain "Checking your photo..." line. */
export function uploadProgressLine(progress: CompanionUploadProgress | null | undefined, elapsedSeconds: number): string | null {
  if (!progress || progress.active !== true) return null;
  if (progress.phase === "waiting") return i18n._({ id: "Waiting for the computer, then cutting out your picture", message: "Waiting for the computer, then cutting out your picture" });
  const estimate = Number.isFinite(progress.estimate_seconds) && progress.estimate_seconds > 0 ? Math.round(progress.estimate_seconds) : 8;
  if (elapsedSeconds > estimate * 1.5 + 2) return i18n._({ id: "Still cutting out your picture", message: "Still cutting out your picture" });
  return i18n._({ id: "Cutting out your picture, about {seconds} s", message: "Cutting out your picture, about {seconds} s", values: { seconds: estimate } });
}
