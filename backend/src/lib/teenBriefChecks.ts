// HOME-04: the scheduler side of the teen brief. One check per teen whose guardian turned it on (teenBriefOn: a guardian's own live stamp).
// At most one note a local day, at 07:00 or after, sent as one in-app notice (type brief.teen) to the teen alone (`recipientId`). The adult helper thread is
// not used (a teen may not have one). Quiet hours and a guardian's quiet time hold it back (it is tried again next minute, nothing is queued).
// No model turn, no tool, no notice type that reads mail.
import { eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { morningNoteRuns, people } from "@/db/schema";
import { audienceBand } from "@/lib/audience";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { quietHours, trigger } from "@/lib/notifications";
import { proactivePaused } from "@/lib/proactivePause";
import { teenBriefOn } from "@/lib/settings";
import { defaultZone, wallClock } from "@/lib/schedules/store";
import type { PersonRow } from "@/types";
import type { ProactiveCheck } from "@/lib/accounts/proactiveScheduler";
import { composeTeenBrief, guardedTeenBriefReader, type TeenBriefReaders } from "./teenBrief";
import { realTeenBriefReaders } from "./teenBriefSources";

export type TeenBriefDeps = { now?: () => Date; zone?: (personId: string) => string; readers?: TeenBriefReaders };

const TEEN_BRIEF_TIME = "07:00";

export function teenBriefChecks(deps: TeenBriefDeps = {}): ProactiveCheck[] {
  const rows = db.select().from(people).where(isNull(people.deletedAt)).all() as PersonRow[];
  return rows
    .filter((person) => person.enabled && audienceBand(person) === "teen" && teenBriefOn(person.id) && !proactivePaused(person.id))
    .map((person) => ({
      id: `teen-brief:${person.id}`,
      personId: person.id,
      mailboxLabel: "your morning brief",
      everyMs: 60_000,
      async run(): Promise<void> {
        // Asked again at run time: a guardian who turned it off a minute ago stops today's note.
        if (!teenBriefOn(person.id) || proactivePaused(person.id)) return;
        const clock = wallClock((deps.now ?? (() => new Date()))(), (deps.zone ?? defaultZone)(person.id));
        if (clock.time < TEEN_BRIEF_TIME) return;
        // Inside the household's or the teen's quiet hours, or a guardian's quiet time (HOME-05, folded into quietHours): wait, and try again later.
        if (quietHours(person, (deps.now ?? (() => new Date()))()).active) return;
        if (db.select().from(morningNoteRuns).where(eq(morningNoteRuns.personId, person.id)).get()?.day === clock.date) return;
        db.insert(morningNoteRuns).values({ personId: person.id, day: clock.date }).onConflictDoUpdate({ target: morningNoteRuns.personId, set: { day: clock.date } }).run();
        try {
          const note = await composeTeenBrief(person.id, guardedTeenBriefReader(deps.readers ?? realTeenBriefReaders));
          resolveIssue("teen_brief", "prepare_failed", { suppressNotification: true });
          if (!note) return;
          // Read again right before sending: a guardian who switched it off while the note was written stops it.
          if (!teenBriefOn(person.id)) return;
          await trigger("brief.teen", { text: note.text }, { personId: person.id, recipientId: person.id });
        } catch {
          // Never thrown out: the scheduler would tell this teen "sign in again" and raise a mail-check issue, both wrong for a brief that reads no mail.
          // The teen hears nothing; the household's Repairs list gets one plain line with no name and no error text.
          console.error("[teen brief] a morning brief could not be prepared");
          await raiseIssue({ source: "teen_brief", key: "prepare_failed", severity: "warning", title: "The teen brief could not be prepared", detail: "Home could not write a morning brief this time. Nothing was sent to anyone. It will try again tomorrow.", fix: null }).catch(() => undefined);
        }
      },
    }));
}
