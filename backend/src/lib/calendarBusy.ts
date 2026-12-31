// Is this person in a calendar meeting right now? Read from their own linked calendar, only to hold back words the robot would say first.
// A short in-memory answer per person, nothing stored. Any failure or slow server reads as free, so a broken account never mutes the robot.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { audienceBand } from "@/lib/audience";
import { briefPersonAllowed } from "@/lib/accounts/briefReadonly";
import { openCalendarSessionFor } from "@/lib/accounts/sessions";
import { listAccounts } from "@/lib/accounts/store";
import type { CalendarSession } from "@/lib/accounts/calendarSession";
import type { PersonRow } from "@/types";

const KEEP_MS = 60_000;
const WAIT_MS = 2_000;
type Open = (person: PersonRow, account: ReturnType<typeof listAccounts>[number]) => Promise<CalendarSession>;
let openForTests: Open | null = null;
const answers = new Map<string, { at: number; busy: boolean }>();

export function __setCalendarBusyForTests(open: Open | null): void { openForTests = open; answers.clear(); }

async function read(person: PersonRow, now: number): Promise<boolean> {
  const accounts = listAccounts(person.id).filter((account) => account.status === "active" && account.verbs.includes("calendar_read"));
  for (const account of accounts) {
    const session = await (openForTests ?? ((p, a) => openCalendarSessionFor(p, a, "calendar_read")))(person, account);
    try {
      const events = await session.list({ from: new Date(now).toISOString(), to: new Date(now + 60_000).toISOString() });
      if (events.some((event) => !event.allDay && Date.parse(event.start) <= now && now < Date.parse(event.end))) return true;
    } finally {
      await session.close();
    }
  }
  return false;
}

export async function inMeetingNow(personId: string, now: number = Date.now()): Promise<boolean> {
  const held = answers.get(personId);
  if (held && now >= held.at && now - held.at < KEEP_MS) return held.busy;
  const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!person || !briefPersonAllowed({ role: person.role, band: audienceBand(person) })) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), WAIT_MS); });
  const busy = await Promise.race([read(person, now).catch(() => false), slow]).finally(() => clearTimeout(timer));
  answers.set(personId, { at: now, busy });
  return busy;
}
