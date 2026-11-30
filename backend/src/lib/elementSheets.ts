// FILM-SHEETS-04: the sheet section of an Element's detail page: the Make sheet button with its time in plain words, the takes waiting for a pick, and the background run
// (a make takes minutes, so the page never waits on it). Characters only: places and props keep the existing look capture. The pictures pass the usual gates in the take tool.
import { entryFor } from "@/lib/elementsDetail";
import { getMediaSubject } from "@/lib/mediaSubjects";
import { listSheetTakes, makeSheetTakes, SHEET_TAKES_DEFAULT } from "@/lib/characterSheet";
import { lookSheetState } from "@/lib/castLookKey";
import type { PersonRow } from "@/types";

/** A take is about a minute on the current picture model. */
export const sheetTimeWords = (takes: number): string => `about ${Math.max(1, Math.round(takes))} min`;

function characterOf(person: PersonRow, id: string): { subjectId: string; name: string } | null {
  const entry = entryFor(person, id);
  const subject = entry?.subject_id ? getMediaSubject(person, entry.subject_id) : null;
  return entry && subject && subject.kind === "character" && subject.owner_person_id === person.id ? { subjectId: subject.id, name: entry.name } : null;
}

/** The takes waiting for the person to pick the golden one. */
export function elementSheetTakes(person: PersonRow, id: string) {
  const who = characterOf(person, id);
  if (!who) return [];
  return listSheetTakes(who.subjectId).map((take) => ({ id: take.file_id, element_id: id, title: `${who.name} take ${take.take}`, subtitle: "Use this one", thumbnail: `/api/files/${take.file_id}/thumb?w=480` }));
}

/** A status row while the takes are being made, or when they could not be (no action on it). */
export function elementSheetStatus(person: PersonRow, id: string) {
  const who = characterOf(person, id);
  const job = who ? sheetJobState(who.subjectId) : undefined;
  if (!job || job.state === "done") return [];
  return [job.state === "running"
    ? { id: "making", title: "Making the sheet", subtitle: `${job.time}. The takes show here when they are ready.`, thumbnail: "" }
    : { id: "failed", title: "The sheet was not made", subtitle: job.line, thumbnail: "" }];
}

/** The button the page offers now. */
export function elementSheetMakers(person: PersonRow, id: string) {
  const who = characterOf(person, id);
  if (!who) return [];
  const has = !!lookSheetState(who.subjectId).sheet_file_id;
  return [{ id, title: has ? "Make the sheet again" : "Make sheet", subtitle: `${sheetTimeWords(SHEET_TAKES_DEFAULT)}, ${SHEET_TAKES_DEFAULT} takes. You pick the best one.`, takes: String(SHEET_TAKES_DEFAULT) }];
}

interface JobState { state: "running" | "done" | "failed"; line: string; time: string }
const jobs = new Map<string, JobState>();
const running = new Set<Promise<unknown>>();
export const sheetJobState = (subjectId: string): JobState | undefined => jobs.get(subjectId);
export async function __waitSheetJobsForTests(): Promise<void> { while (running.size) await Promise.allSettled([...running]); }

/** Start the takes in the background. A second start while one runs is refused in a plain line. */
export async function runSheetJob(person: PersonRow, id: string, input: { takes?: number }): Promise<{ ok: true; line: string } | { ok: false; line: string }> {
  const who = characterOf(person, id);
  if (!who) return { ok: false, line: "That one is not available. Open it from the list and try again." };
  if (jobs.get(who.subjectId)?.state === "running") return { ok: false, line: `A sheet for ${who.name} is already being made. It shows on this page when it is ready.` };
  const takes = Math.max(1, Math.min(8, input.takes ?? SHEET_TAKES_DEFAULT));
  const time = sheetTimeWords(takes);
  jobs.set(who.subjectId, { state: "running", line: "", time });
  const work: Promise<unknown> = (async () => {
    const made = await makeSheetTakes(person, who.subjectId, { takes });
    jobs.set(who.subjectId, made.ok ? { state: "done", line: "", time } : { state: "failed", line: made.line, time });
  })().catch((error) => { jobs.set(who.subjectId, { state: "failed", line: error instanceof Error && error.message ? error.message : "The sheet could not be made. Try again in a moment.", time }); }).finally(() => running.delete(work));
  running.add(work);
  return { ok: true, line: `Making the sheet, ${time}. The takes show on this page when they are ready.` };
}
