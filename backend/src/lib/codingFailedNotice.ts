// CODE-NOTIFY-03: tells a person their coding session stopped with a problem, through the same `trigger` path as `coding.needs_you` and
// `coding.session_done`, so it lands in Activity and, for the opted-in adult, the closed-phone alert (closedPushWaiting.ts).
// Rules: one notice per stopped turn (the repeat key is the turn id); never for a stop the person asked for; adults only, and Code admission is
// checked now, at send time (a child, a teen, a guest, or an adult whose Coding is off gets nothing). The line is fixed words: no session name,
// path, prompt or error text (rule 6a). Nothing here may throw or wait: the turn's own error handling runs first and never sees this.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { isAdultRole } from "@/lib/audience";
import { codeAdmitted } from "@/lib/closedPushWaiting";
import { trigger } from "@/lib/notifications";
import type { PersonRow } from "@/types";

export interface StoppedTurn { id: string; sessionId: string; personId: string }

/** The watchdog's and limits' reasons: the per-message wall clock, the quiet stop and the session's own time cap. Any other reason is the person's or the household's own stop. */
const LIMIT_STOPS = new Set(["wall_clock", "quiet_stop", "session_max_time"]);

type Notifier = (typeId: string, vars: Record<string, string>, opts: { personId: string; repeatKey: string }) => unknown;
let notifier: Notifier = trigger;
/** Tests only: replace the notifier (null puts the real one back). */
export function __setFailedNoticeTriggerForTests(fn: Notifier | null): void { notifier = fn ?? trigger; }

/** A turn ended in failure (the worker died, the model failed, the sandbox or gateway could not start). */
export function noticeSessionFailed(turn: StoppedTurn): void {
  try {
    const person = db.select().from(people).where(and(eq(people.id, turn.personId), isNull(people.deletedAt))).get() as PersonRow | undefined;
    if (!person || !isAdultRole(person.role) || !codeAdmitted(person)) return;
    const sent = notifier("coding.session_failed", { session: turn.sessionId }, { personId: person.id, repeatKey: `session_failed:${turn.id}` });
    if (sent && typeof (sent as Promise<unknown>).catch === "function") void (sent as Promise<unknown>).catch(() => undefined);
  } catch { /* a failed notice never fails or delays the turn's own handling */ }
}

/** A turn was stopped with this reason: only the watchdog's and the limits' reasons notify. */
export function noticeSessionLimitStop(turn: StoppedTurn, reason: string): void {
  if (LIMIT_STOPS.has(reason)) noticeSessionFailed(turn);
}

/** An unattended run was marked blocked after repeated failing test cycles. It stands in for `coding.session_done` (the caller raises one or the other, never both); the repeat key matches a failed turn's, so one stop is one notice. */
export function noticeSessionBlocked(turn: StoppedTurn): void { noticeSessionFailed(turn); }
