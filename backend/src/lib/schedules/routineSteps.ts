// HOME-06 (chat): a routine said or typed in chat, or read from a photo by the model, arrives as a few steps. Each step becomes one
// ordinary turn schedule through createTurnSchedule, so every limit and age rule applies unchanged. The person sees every step on a
// card first; the whole routine is checked before anything is made, and a failure part way removes what was made.
import { cancelTurnSchedule, createTurnSchedule, listTurnSchedules, TURN_TEXT_MAX, type TurnScheduleView } from "@/lib/schedules/turnSchedules";
import { defaultZone, wallClock } from "@/lib/schedules/store";
import { scheduleActor, type SchedulePerson } from "@/lib/schedules/guard";

export const ROUTINE_STEP_MAX = 8;
const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const DAY_LABEL: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

export type RoutineStepArg = { text?: unknown; time?: unknown; days?: unknown; date?: unknown };
export type PlannedStep = { text: string; time: string; days: number[] | null; date: string | null; onceAt: string | null; when: string };
export type RoutinePlan = { ok: true; steps: PlannedStep[] } | { ok: false; text: string };

const REFUSED = "Only an adult can set up a routine. Ask an adult in your household to do it.";

function realDate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
}

/** The UTC instant a wall-clock date and time has in a zone. A time that does not exist (clocks jump forward) moves to the later real time;
 * a time that happens twice (clocks fall back) takes the first one. */
export function zonedInstant(date: string, time: string, zone: string): Date {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const want = `${date} ${time}`;
  const offsetAt = (instant: number): number => { const c = wallClock(new Date(instant), zone); return Date.parse(`${c.date}T${c.time}:00Z`) - instant; };
  const offsets = [...new Set([offsetAt(guess - 86_400_000), offsetAt(guess + 86_400_000)])];
  const exact = offsets.map((off) => guess - off).filter((instant) => { const c = wallClock(new Date(instant), zone); return `${c.date} ${c.time}` === want; }).sort((a, b) => a - b);
  return new Date(exact[0] ?? guess - offsets[0]!);
}

function describeDays(days: number[]): string {
  const key = days.join(",");
  if (key === "1,2,3,4,5") return "weekdays";
  if (key === "6,7") return "weekends";
  if (days.length === 7) return "every day";
  return days.map((d) => DAY_LABEL[DAY_NAMES[d - 1]!]).join(", ");
}

/** Checks the steps a model wrote, all or nothing. A step names a time and either days of the week or one date. */
export function planRoutine(actor: SchedulePerson | null | undefined, raw: unknown, now: Date = new Date()): RoutinePlan {
  if (!scheduleActor(actor)) return { ok: false, text: REFUSED };
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, text: "There are no steps yet. Say what should happen and when, for example: every weekday at 7 remind me to take the bins out." };
  if (raw.length > ROUTINE_STEP_MAX) return { ok: false, text: `A routine can have up to ${ROUTINE_STEP_MAX} steps. Split the rest into a second routine.` };
  const steps: PlannedStep[] = [];
  for (const [index, item] of raw.entries()) {
    const n = index + 1;
    const step = (item && typeof item === "object" ? item : {}) as RoutineStepArg;
    const text = typeof step.text === "string" ? step.text.trim() : "";
    if (!text) return { ok: false, text: `Step ${n} has no words. Say what it should do.` };
    if (text.length > TURN_TEXT_MAX) return { ok: false, text: `Step ${n} is too long. Keep it under ${TURN_TEXT_MAX} characters.` };
    if (typeof step.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(step.time)) return { ok: false, text: `Step ${n} needs a time as hours and minutes, like 18:30.` };
    if (typeof step.date === "string" && step.date !== "") {
      const day = realDate(step.date);
      if (!day) return { ok: false, text: `Step ${n} has a date I could not read. Give it as year-month-day, like 2027-01-14.` };
      const at = zonedInstant(step.date, step.time, defaultZone(actor!.id));
      if (at.getTime() <= now.getTime()) return { ok: false, text: `Step ${n} is for a time that has already passed. Pick a later date.` };
      steps.push({ text, time: step.time, days: null, date: step.date, onceAt: at.toISOString(), when: `${step.date} at ${step.time}` });
      continue;
    }
    const names = Array.isArray(step.days) ? step.days.filter((d): d is string => typeof d === "string").map((d) => d.toLowerCase().slice(0, 3)) : [];
    const days = DAY_NAMES.map((name, i) => (names.includes(name) ? i + 1 : 0)).filter((d) => d > 0);
    if (days.length === 0 || names.some((d) => !(DAY_NAMES as readonly string[]).includes(d))) return { ok: false, text: `Step ${n} needs the days it runs (mon to sun) or one date.` };
    steps.push({ text, time: step.time, days, date: null, onceAt: null, when: `${step.time} on ${describeDays(days)}` });
  }
  return { ok: true, steps };
}

/** The words on the card: each step with its time, so the person knows what will be made. */
export function routineCard(steps: readonly PlannedStep[]): string {
  const lines = steps.map((s, i) => `${i + 1}. ${s.when}: ${s.text}`).join(" ");
  return `Set up this routine as ${steps.length} scheduled task${steps.length === 1 ? "" : "s"}? ${lines} You can stop any of them in Scheduled tasks.`;
}

type Create = typeof createTurnSchedule;

/** Makes every step, or none: a step that cannot be saved, or that throws, takes back the ones already made. A step the person already has
 * (same words and time) is not made twice, so confirming the same card again changes nothing. */
export function createRoutine(actor: SchedulePerson, plan: Extract<RoutinePlan, { ok: true }>, companionId: string | null, create: Create = createTurnSchedule): { ok: true; tasks: TurnScheduleView[]; skipped: number } | { ok: false; text: string } {
  const have = listTurnSchedules(actor.id);
  const same = (step: PlannedStep) => have.some((t) => t.text === step.text && (step.onceAt ? t.once_at === step.onceAt : t.time === step.time && JSON.stringify(t.days) === JSON.stringify(step.days)));
  const fresh = plan.steps.filter((step) => !same(step));
  const made: TurnScheduleView[] = [];
  const undo = () => { for (const task of made) { try { cancelTurnSchedule(actor.id, task.id); } catch { /* keep taking the rest back */ } } };
  try {
    for (const step of fresh) {
      const result = create({ person: actor, text: step.text, ...(step.onceAt ? { onceAt: step.onceAt } : { time: step.time, days: step.days! }), companionId });
      if (!result.ok) { undo(); return { ok: false, text: `${result.text} Nothing was saved.` }; }
      made.push(result.task);
    }
  } catch {
    undo();
    return { ok: false, text: "I could not save that routine. Nothing was saved. Try again in a moment." };
  }
  return { ok: true, tasks: made, skipped: plan.steps.length - fresh.length };
}
