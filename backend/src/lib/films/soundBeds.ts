import { applyAssemblyPolicy } from "@/lib/films/assemblyPolicy";
import type { FilmPlan } from "@/lib/films/plan";
import { filmShotList } from "@/lib/films/verifyFinished";

/** FILM-CRAFT item 5 (B2.3): one ambient bed per run of shots in one location, made from the first sound sentence of the run and laid under the cut for the whole run, so the place does
 *  not restart at every cut. The sound engine makes up to 40 s; a longer run keeps the clips' own sound after that. At most MAX_BEDS beds (the edit allows 12 steps). */
export const MAX_BEDS = 6, MAX_BED_MAKE_SECONDS = 40, BED_OVERLAP_S = 0.5;
export interface BedRequest { location: string; description: string; /** When the run starts in the finished film, in seconds. */ start_s: number; /** How long the run lasts. */ seconds: number; /** How long a sound to ask the engine for (never above its limit). */ make_seconds: number }

export function bedPlan(given: FilmPlan): BedRequest[] {
  const plan = applyAssemblyPolicy(given); // the same plan the cut is made from, so the times match its title card and seams
  const kept = plan.shots.filter((shot) => (shot as { kept?: boolean }).kept !== false);
  const times = filmShotList(plan).shots;
  const beds: BedRequest[] = [];
  let open: { location: string; start: number; end: number; description: string } | null = null;
  const close = () => { if (open?.description) { const seconds = Math.round((open.end - open.start) * 100) / 100; beds.push({ location: open.location, description: open.description, start_s: Math.round(open.start * 100) / 100, seconds, make_seconds: Math.min(MAX_BED_MAKE_SECONDS, Math.max(3, Math.ceil(seconds))) }); } open = null; };
  kept.forEach((shot, i) => {
    const place = shot.location?.trim() ?? "";
    const time = times[i]!;
    if (open && open.location === place) { open.end = time.end_s; if (!open.description && shot.sound?.trim()) open.description = shot.sound.trim(); return; }
    close();
    open = { location: place, start: time.start_s, end: time.end_s, description: shot.sound?.trim() ?? "" };
  });
  close();
  // Where the place changes the two beds overlap for half a second (a quarter either side), so the room fades across instead of dipping.
  const joined = beds.slice(0, MAX_BEDS).map((bed, i, all) => {
    const early = i > 0 ? Math.min(BED_OVERLAP_S / 2, bed.start_s) : 0, late = i < all.length - 1 ? BED_OVERLAP_S / 2 : 0;
    const seconds = Math.round((bed.seconds + early + late) * 100) / 100;
    return { ...bed, start_s: Math.round((bed.start_s - early) * 100) / 100, seconds, make_seconds: Math.min(MAX_BED_MAKE_SECONDS, Math.max(3, Math.ceil(seconds))) };
  });
  return joined;
}
