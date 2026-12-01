// FILM-CRAFT item 7: the device finish for a film's type. The Stack's `capture_look` op does the picture and sound work; this file only says
// which type gets which device and builds the one separate edit that runs on the CLEAN joined film (the film job's own finished-item check
// sees the clean cut, then the look's job is checked again on the final file). Overlay text is generic on purpose: a camera name and a
// running clock, never a real brand, station or platform mark (docs/TRADEMARKS.md). No on-screen disclosure mark is added (owner decision, 2026-12-02).
import type { CaptureLookPreset } from "@/lib/videos/editPlan";
import type { FilmPlan } from "./plan";

export interface CaptureLookChoice { preset: CaptureLookPreset; label?: string }
const BY_TYPE: Record<string, CaptureLookChoice> = {
  "phone-capture": { preset: "phone" },
  "doorbell-camera": { preset: "security_cam", label: "FRONT DOOR" },
  "tv-commercial": { preset: "broadcast" },
  "drama": { preset: "cinema_film" },
  "tv-cartoon": { preset: "drawn_on_twos" },
};
export function captureLookFor(typeId: string | undefined): CaptureLookChoice | null { return typeId && Object.hasOwn(BY_TYPE, typeId) ? { ...BY_TYPE[typeId]! } : null; }

/** The edit_video arguments for the look step on the finished join `clipJobId`, or null when the film's type has no device finish. */
export function captureLookCall(plan: Pick<FilmPlan, "preset">, clipJobId: string, nowS: number): Record<string, unknown> | null {
  const choice = captureLookFor(plan.preset);
  if (!choice) return null;
  const clocked = choice.preset === "security_cam" || choice.preset === "camcorder_tape";
  return { change: "capture_look", clip: clipJobId, capture: choice.preset, ...(choice.label ? { capture_label: choice.label } : {}), ...(clocked ? { capture_clock_s: Math.floor(nowS) } : {}) };
}
