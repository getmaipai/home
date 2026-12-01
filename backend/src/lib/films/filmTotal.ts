import { filmOverhead, titleCardText } from "@/lib/videos/editPlan";
import { overlapSeconds } from "@/lib/films/assemblyPolicy";
import type { FilmPlan } from "@/lib/films/plan";

/** The film's whole running time in seconds: the kept shots joined (less each seam's overlap) plus the title card and credits. */
export function filmTotalSeconds(plan: FilmPlan): number {
  const kept = plan.shots.filter((s) => s.kept !== false);
  const joined = kept.reduce((sum, s) => sum + s.seconds, 0) - overlapSeconds(kept);
  return Math.round(joined + filmOverhead(plan.title_card === false ? false : titleCardText(plan.title, plan.summary), plan.credits_card !== false, plan.cast.length + 1));
}
/** The same in plain words, for the approval before Render. */
export function filmTotalLine(plan: FilmPlan): string {
  const total = filmTotalSeconds(plan), minutes = Math.floor(total / 60), seconds = total % 60;
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return `The finished film runs about ${minutes ? `${unit(minutes, "minute")}${seconds ? ` ${unit(seconds, "second")}` : ""}` : unit(seconds, "second")}, with its title and credits.`;
}
