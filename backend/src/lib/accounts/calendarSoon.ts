// "Starts soon": one alert, in fixed words, for a timed calendar event that starts within 15 minutes. No model. Off by default
// (a linked phone already alerts). One check per adult who turned on calendar.soon_alerts and has a calendar read grant.
import { createHash } from "node:crypto";
import { isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { audienceBand } from "@/lib/audience";
import { trigger } from "@/lib/notifications";
import { proactivePaused } from "@/lib/proactivePause";
import { getPersonSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { briefPersonAllowed } from "./briefReadonly";
import type { CalendarClashDeps } from "./calendarClash";
import type { ProactiveCheck } from "./proactiveScheduler";
import { openCalendarSessionFor } from "./sessions";
import { listAccounts } from "./store";

const EVERY_MS = 5 * 60_000;
const SOON_MS = 15 * 60_000;

const accountsOf = (personId: string) => listAccounts(personId).filter((account) => account.status === "active" && account.verbs.includes("calendar_read"));

export async function calendarSoonChecks(deps: CalendarClashDeps = {}): Promise<ProactiveCheck[]> {
  const rows = db.select().from(people).where(isNull(people.deletedAt)).all() as PersonRow[];
  const now = deps.now ?? (() => new Date());
  const openSession = deps.openSession ?? ((person: PersonRow, account: ReturnType<typeof listAccounts>[number]) => openCalendarSessionFor(person, account, "calendar_read"));
  return rows
    .filter((person) => person.enabled && briefPersonAllowed({ role: person.role, band: audienceBand(person) }) && getPersonSettingValue(person, "calendar.soon_alerts") === true && !proactivePaused(person.id))
    .filter((person) => accountsOf(person.id).length > 0)
    .map((person) => ({
      id: `calendar-soon:${person.id}`,
      personId: person.id,
      mailboxLabel: "your calendar",
      everyMs: EVERY_MS,
      async run(): Promise<void> {
        const from = now();
        const until = from.getTime() + SOON_MS;
        for (const account of accountsOf(person.id)) {
          const session = await openSession(person, account);
          try {
            for (const event of await session.list({ from: from.toISOString(), to: new Date(until).toISOString() })) {
              const start = Date.parse(event.start);
              if (event.allDay || !(start > from.getTime() && start <= until)) continue;
              // Once per event and start time. Hashed, so the delivery row keeps no calendar text.
              const key = createHash("sha256").update(`${event.uid ?? `${event.calendar}:${event.title}`}|${start}`).digest("hex").slice(0, 32);
              await trigger("calendar.soon", {}, { personId: person.id, repeatKey: `calendar-soon:${key}` });
            }
          } finally {
            await session.close();
          }
        }
      },
    }));
}
