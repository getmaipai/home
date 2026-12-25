import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { formatTimeline, turnSpeechTimings, turnTraceOn, turnTraces, withoutWords } from "@/lib/robotTurnTrace";

export const robotTurnTraceRoutes = apiRouter();

const getRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["turn"],
  summary: "Read the robot turn timeline (owner/admin only)",
  description: "Stages, times and machine reasons for recent robot turns, newest last. No words, names or record ids: heard and said words stay in the hub's local file. Empty while the setting diagnostics.turn_trace is off.",
  middleware: [requireRole("owner", "admin")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ on: z.boolean(), traces: z.array(z.record(z.string(), z.unknown())), timings: z.array(z.object({ id: z.string(), stt_ms: z.number().nullable(), tts_first_audio_ms: z.number().nullable() })), timeline: z.string() }) } }, description: "The recorded turns and the same as plain text." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});

robotTurnTraceRoutes.openapi(getRoute, (c) => {
  const rows = withoutWords(turnTraces());
  return c.json({ on: turnTraceOn(), traces: rows as unknown as Record<string, unknown>[], timings: rows.map((row) => ({ id: row.id, ...turnSpeechTimings(row) })), timeline: formatTimeline(rows) }, 200);
});
