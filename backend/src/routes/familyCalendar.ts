/** FAMILY-CAL-01: the family free/busy read. A person's own signed-in browser only. */
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { FAMILY_FREE_MAX_DAYS, familyDays, familyFree } from "@/lib/accounts/familyFree";

export const familyCalendarRoutes = apiRouter();

const UNAVAILABLE = "Family free time is not available here. Open it from your own sign-in on your own browser.";

const DAYS_AHEAD = 90;

/** True when every day is between today (hub time) and DAYS_AHEAD from it. */
function inWindow(days: string[]): boolean {
  const day = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  return days[0]! >= day(0) && days[days.length - 1]! <= day(DAYS_AHEAD);
}

const Slot = z.object({ start: z.string().describe("Local start, YYYY-MM-DDTHH:MM"), end: z.string().describe("Local end, YYYY-MM-DDTHH:MM") });
const Named = z.object({ personId: z.string(), name: z.string() });
const FamilyFreeSchema = z.object({
  members: z.array(Named.extend({
    status: z.enum(["ok", "unknown"]).describe("unknown: this calendar could not be read completely"),
    days: z.array(z.object({ date: z.string(), free: z.array(Slot) })),
  })).describe("The people who share their own busy times"),
  everyone: z.object({ basedOn: z.array(Named), free: z.array(Slot) }).describe("Time everyone in basedOn is free; empty with fewer than two"),
});

const freeRoute = createRoute({
  method: "get",
  path: "/free",
  tags: ["Family calendar"],
  summary: "When family members who share are free",
  middleware: [requireAuth] as const,
  request: { query: z.object({ from: z.string().describe("First day, YYYY-MM-DD"), to: z.string().describe("Last day, included, YYYY-MM-DD") }) },
  responses: {
    200: { content: { "application/json": { schema: FamilyFreeSchema } }, description: "Free times only, never event details." },
    ...errorResponses({ 400: "The dates are not usable", 401: "Sign in first", 403: "Not available here" }),
  },
});
familyCalendarRoutes.openapi(freeRoute, async (c) => {
  // A robot or any paired device may sit in a shared room, so it never gets the household view.
  if (c.get("deviceId")) return c.json({ error: UNAVAILABLE }, 403);
  const { from, to } = c.req.valid("query");
  const days = familyDays(from, to);
  // Planning only: nobody walks back through another person's past, or far ahead.
  if (!days || !inWindow(days)) return c.json({ error: `Choose days from today up to ${DAYS_AHEAD} days ahead, at most ${FAMILY_FREE_MAX_DAYS} at once, written like 2027-01-31.` }, 400);
  const result = await familyFree(c.get("person"), days);
  if (!result) return c.json({ error: UNAVAILABLE }, 403);
  // Counts only, naming nobody (rule 6a).
  console.log(`[family-calendar] members=${result.members.length} unknown=${result.members.filter((m) => m.status === "unknown").length}`);
  return c.json(result, 200);
});
