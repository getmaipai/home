// CAL-SCREEN-01: the calendar screen's read of the signed-in person's own linked calendar. It opens the same account
// session the chat tool reads through, under the same role rules (`tools.calendar.roles`). Read only.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { speakerAgeBand } from "@/lib/ageBand";
import { calendarAllowed } from "@/lib/accounts/calendarTool";
import { CalendarError, EVENT_LIMIT } from "@/lib/accounts/calendarSession";
import { openCalendarSessionFor } from "@/lib/accounts/sessions";
import { defaultAccountFor } from "@/lib/accounts/store";
import { calendarRoleOverride } from "@/lib/turnMachine/toolGates";

export const calendarRoutes = apiRouter();

const REFUSED = "The calendar is not turned on for you. An admin can change that in Settings.";
const UNREADABLE = "Home could not read your calendar. Reconnect it in Settings, then try again.";
const eventSchema = z.object({ title: z.string(), start: z.string(), end: z.string(), all_day: z.boolean(), location: z.string().nullable(), calendar: z.string() });

calendarRoutes.openapi(createRoute({
  method: "get", path: "/events", tags: ["Calendar"], summary: "My coming events", middleware: [requireAuth] as const,
  request: { query: z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), days: z.coerce.number().int().min(1).max(62).default(14) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ connected: z.boolean(), more: z.boolean(), events: z.array(eventSchema) }) } }, description: "The caller's own events." }, ...errorResponses({ 401: "Not signed in", 403: REFUSED, 502: UNREADABLE }) },
}), async (context) => {
  const person = context.get("person");
  const { from, days } = context.req.valid("query");
  const allowed = calendarAllowed({ actor: person, band: speakerAgeBand(person, new Date()), surfaceClass: "written", spoken: false, bare: false }, { roleAllowed: calendarRoleOverride, hasAccount: () => true });
  if (!allowed) return context.json({ error: REFUSED }, 403);
  const account = defaultAccountFor(person.id, "calendar_read");
  if (account === null) return context.json({ connected: false, more: false, events: [] }, 200);
  const start = from ? new Date(`${from}T00:00:00`) : new Date(new Date().setHours(0, 0, 0, 0));
  const end = new Date(start);
  end.setDate(end.getDate() + days);
  try {
    const session = await openCalendarSessionFor(person, account, "calendar_read");
    try {
      const names = new Map((await session.calendars()).map((item) => [item.id, item.name]));
      const found = await session.list({ from: start.toISOString(), to: end.toISOString() });
      return context.json({ connected: true, more: found.length >= EVENT_LIMIT, events: found.slice(0, EVENT_LIMIT).map((event) => ({ title: event.title, start: event.start, end: event.end, all_day: event.allDay, location: event.location ?? null, calendar: names.get(event.calendar) ?? "" })) }, 200);
    } finally {
      await session.close();
    }
  } catch (error) {
    if (error instanceof CalendarError) return context.json({ error: UNREADABLE }, 502);
    throw error;
  }
});
