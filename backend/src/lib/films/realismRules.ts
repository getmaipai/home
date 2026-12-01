// FILM-CRAFT item 8: what each film type declares about its finished sound and picture. The Stack's `media.verify` measures only what is sent
// here (docs/design: report only what the type profile declares, never block on rhythm). One table, one place for every number.
import type { FilmPlan } from "./plan";
import { assemblyFor } from "./assemblyPolicy";

/** The Stack's `expect.realism` shape (stack/backend/src/media/verifyRealism.ts RealismSpec). */
export interface RealismSpecArg {
  loudness?: { target_lufs: number; tolerance_lu: number };
  true_peak_max_db?: number;
  no_digital_silence?: boolean;
  cut_level_step_db?: number;
  cuts?: { tolerance_s: number };
  rhythm?: { min_spread: number };
}
export interface TypeRealism {
  realism: RealismSpecArg;
  /** Frame rate the finished film runs at, when the capture look makes it so. */
  fps?: number;
  /** Camera every shot should show. Absent: not checked. */
  camera?: "still" | "handheld";
}
const base: RealismSpecArg = { true_peak_max_db: -0.5, no_digital_silence: true, cut_level_step_db: 12, cuts: { tolerance_s: 0.35 } };
export const REALISM_RULES: Record<string, TypeRealism> = {
  "talking-head": { realism: { ...base, loudness: { target_lufs: -20, tolerance_lu: 8 }, cut_level_step_db: 10 }, camera: "still" },
  "phone-capture": { realism: { ...base, loudness: { target_lufs: -23, tolerance_lu: 9 } }, fps: 30, camera: "handheld" },
  "short-form-social": { realism: { ...base, loudness: { target_lufs: -16, tolerance_lu: 6 }, rhythm: { min_spread: 0.2 } } },
  "doorbell-camera": { realism: { ...base, loudness: { target_lufs: -26, tolerance_lu: 9 } }, fps: 15, camera: "still" },
  "drama": { realism: { ...base, loudness: { target_lufs: -23, tolerance_lu: 8 }, cut_level_step_db: 10, rhythm: { min_spread: 0.15 } } },
  "nature-film": { realism: { ...base, loudness: { target_lufs: -23, tolerance_lu: 8 }, cut_level_step_db: 10 } },
  "tv-commercial": { realism: { ...base, loudness: { target_lufs: -22, tolerance_lu: 6 }, true_peak_max_db: -2, rhythm: { min_spread: 0.15 } }, fps: 30 },
  "tv-cartoon": { realism: { ...base, loudness: { target_lufs: -23, tolerance_lu: 8 } }, camera: "still" },
};
const DEFAULT_TYPE = "drama";
export function realismFor(plan: Pick<FilmPlan, "preset">): TypeRealism {
  const id = plan.preset && Object.hasOwn(REALISM_RULES, plan.preset) ? plan.preset : DEFAULT_TYPE;
  return REALISM_RULES[id]!;
}
/** A plain line when the type's profile says no music (`assembly.music`, one definition) and music was mixed in, else null. The pipeline knows what it mixed, so this is not a measurement of the file. */
export function musicProblem(plan: Pick<FilmPlan, "preset">, musicMixed: boolean): string | null {
  return musicMixed && assemblyFor(plan).music === "none" ? "This kind of film has no music, but a score was added. Make the film again without music." : null;
}
