// The diary of notable moments (lib/diary.ts): admins only.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { listDiary } from "@/lib/diary";

export const diaryRoutes = apiRouter();

diaryRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Diary"], summary: "Notable moments of the last 7 days (admin)",
  middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(z.object({ day: z.string(), lines: z.array(z.string()) })) } }, description: "Newest day first, plain lines only." }, ...errorResponses({ 403: "Admin access is required" }) },
}), (c) => c.json(listDiary(), 200));
