import type { FilmPlan } from "@/lib/films/plan";
import { getFilmTypeProfile, type FilmTypeProfile } from "@/lib/films/reelFormats";
import { SEAM_SECONDS } from "@/lib/videos/editPlan";

/** FILM-CRAFT item 2: how a film is put together follows its video type, in code and never by the model. Cuts are the default; a dissolve or a fade only where the planner
 *  marked time passing and the type allows it; the title card, credits, bars, film look and music are on or off per type (typeProfiles.json `assembly`). */
export type FilmAssembly = FilmTypeProfile["assembly"] & { camera: FilmTypeProfile["camera"] };
export const FIXED_MOTION = "static frame: the camera is locked off and does not move; only the subject moves";
const FADE_KINDS = new Set(["fade", "fadeblack", "fadewhite", "crossfade", "dissolve"]);

/** A plan with no (or an unknown) type is a drama, the planner's own default. */
export function assemblyFor(plan: Pick<FilmPlan, "preset">): FilmAssembly {
  const profile = getFilmTypeProfile(plan.preset ?? "drama") ?? getFilmTypeProfile("drama")!;
  return { ...profile.assembly, camera: profile.camera };
}

/** The seam kind a type allows for what the planner wrote: a cut unless the planner marked time passing; then a fade for a cinema type, else a dissolve when the type has any blend; anything else is a cut. */
export function allowedTransition(assembly: FilmAssembly, kind: string | undefined): string {
  if (!kind || !FADE_KINDS.has(kind)) return "cut";
  if (assembly.fades) return kind === "dissolve" ? "dissolve" : kind === "crossfade" ? "fade" : kind;
  return assembly.dissolve ? "dissolve" : "cut";
}
export function transitionAllowed(assembly: FilmAssembly, kind: string | undefined): boolean {
  return (kind ?? "cut") === allowedTransition(assembly, kind) || (kind === undefined);
}

/** The plan with the type's assembly settings applied. Safe to run twice. A card the type leaves out is switched off; a card the type has stays as the plan set it. */
export function applyAssemblyPolicy(plan: FilmPlan): FilmPlan {
  const assembly = assemblyFor(plan);
  const { look: _look, letterbox: _letterbox, ...rest } = plan;
  return {
    ...rest,
    ...(assembly.look && plan.look ? { look: plan.look } : {}),
    ...(assembly.bars && plan.letterbox ? { letterbox: plan.letterbox } : {}),
    ...(assembly.title ? {} : { title_card: false }),
    ...(assembly.credits ? {} : { credits_card: false }),
    shots: plan.shots.map((given, i) => {
      // A fixed camera (a doorbell) is one stationary frame: every shot has the first shot's frame, a locked-off camera and no blend.
      const shot = assembly.camera === "fixed" ? { ...given, framing: plan.shots[0]!.framing, motion: FIXED_MOTION } : given;
      if (i === 0) return shot; // the first shot has no seam before it
      const { transition: _t, ...bare } = shot;
      const kind = assembly.camera === "fixed" ? "cut" : allowedTransition(assembly, shot.transition);
      return (kind && kind !== "cut" ? { ...bare, transition: kind } : bare) as FilmPlan["shots"][number];
    }),
  };
}

/** How many seams of the kept shots blend (each overlaps SEAM_SECONDS); a cut overlaps nothing. */
export function blendedSeams(shots: ReadonlyArray<{ transition?: string }>): number {
  return shots.slice(1).filter((shot) => (shot.transition ?? "cut") !== "cut").length;
}
export function overlapSeconds(shots: ReadonlyArray<{ transition?: string }>): number { return blendedSeams(shots) * SEAM_SECONDS; }
