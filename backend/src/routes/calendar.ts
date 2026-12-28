// CAL-SCREEN-01: the calendar screen's read of the signed-in person's own linked calendar. It opens the same account
// session the chat tool reads through, under the same role rules (`tools.calendar.roles`). Read only.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { speakerAgeBand } from "@/lib/ageBand";
import { calendarAllowed } from "@/lib/accounts/calendarTool";
import { CalendarError, EVENT_LIMIT, type CalendarEvent, type CalendarSession } from "@/lib/accounts/calendarSession";
import { openCalendarSessionFor } from "@/lib/accounts/sessions";
import { defaultAccountFor, listAccounts } from "@/lib/accounts/store";
import { calendarRoleOverride } from "@/lib/turnMachine/toolGates";

/** A YYYY-MM-DD that is on the calendar (not 02-30), so it never rolls into another month. */
const realDay = (day: string): boolean => {
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
};

/** Every event in [from, from + days). A provider read is cut at EVENT_LIMIT, so a full window is split in two and read
 * again, down to one day. An event running across windows comes back once. `more` is true only when one day alone is full. */
async function readWindow(session: CalendarSession, from: Date, days: number, found: Map<string, CalendarEvent>): Promise<boolean> {
  const after = (count: number): Date => { const next = new Date(from); next.setDate(next.getDate() + count); return next; };
  const events = await session.list({ from: from.toISOString(), to: after(days).toISOString() });
  for (const event of events) found.set(`${event.calendar}|${event.uid ?? event.title}|${event.start}`, event);
  if (events.length < EVENT_LIMIT) return false;
  if (days === 1) return true;
  const half = Math.floor(days / 2);
  const first = await readWindow(session, from, half, found);
  const second = await readWindow(session, after(half), days - half, found);
  return first || second;
}

export const calendarRoutes = apiRouter();

const REFUSED = "The calendar is not turned on for you. An admin can change that in Settings.";
const UNREADABLE = "Home could not read your calendar. Reconnect it in Settings, then try again.";
const eventSchema = z.object({ title: z.string(), start: z.string(), end: z.string(), all_day: z.boolean(), location: z.string().nullable(), calendar: z.string() });

calendarRoutes.openapi(createRoute({
  method: "get", path: "/events", tags: ["Calendar"], summary: "My coming events", middleware: [requireAuth] as const,
  request: { query: z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDay, "That day is not on the calendar.").optional(), days: z.coerce.number().int().min(1).max(62).default(14) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ connected: z.boolean(), reconnect: z.boolean(), more: z.boolean(), events: z.array(eventSchema) }) } }, description: "The caller's own events." }, ...errorResponses({ 400: "The from day is not a real date. Use YYYY-MM-DD.", 401: "Not signed in", 403: REFUSED, 502: UNREADABLE }) },
}), async (context) => {
  const person = context.get("person");
  const { from, days } = context.req.valid("query");
  const allowed = calendarAllowed({ actor: person, band: speakerAgeBand(person, new Date()), surfaceClass: "written", spoken: false, bare: false }, { roleAllowed: calendarRoleOverride, hasAccount: () => true });
  if (!allowed) return context.json({ error: REFUSED }, 403);
  const account = defaultAccountFor(person.id, "calendar_read");
  const none = (reconnect: boolean) => context.json({ connected: false, reconnect, more: false, events: [] }, 200);
  // A linked account that stopped working is not the same as none: the person has to sign in again, not link one.
  if (account === null) return none(listAccounts(person.id).some((row) => row.verbs.includes("calendar_read") && (row.status === "expired" || row.status === "failing")));
  const start = from ? new Date(`${from}T00:00:00`) : new Date(new Date().setHours(0, 0, 0, 0));
  try {
    const session = await openCalendarSessionFor(person, account, "calendar_read");
    try {
      const names = new Map((await session.calendars()).map((item) => [item.id, item.name]));
      const byKey = new Map<string, CalendarEvent>();
      const more = await readWindow(session, start, days, byKey);
      const found = [...byKey.values()].sort((a, b) => a.start.localeCompare(b.start));
      return context.json({ connected: true, reconnect: false, more, events: found.map((event) => ({ title: event.title, start: event.start, end: event.end, all_day: event.allDay, location: event.location ?? null, calendar: names.get(event.calendar) ?? "" })) }, 200);
    } finally {
      await session.close();
    }
  } catch (error) {
    if (error instanceof CalendarError && error.kind === "not_connected") return none(true);
    if (error instanceof CalendarError) return context.json({ error: UNREADABLE }, 502);
    throw error;
  }
});
