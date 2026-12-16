// H1 of docs/plans/hub-folder-picker-safety-2026-12-16.md: GET /api/code/import/browse (rule 10). Thin: every rule (the coding grant, the projects root,
// the deny list, the link-safe walk) lives in lib/codingImportRoots.ts. The person id comes from the session, never the request. No log line here holds a
// name or a path (rule 6a). Every error says what went wrong and what to do next.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { codingSessionRefusal } from "@/lib/codingSessions";
import { tryConsume } from "@/lib/rateLimiter";
import { listBrowseFolders, resolveBrowseTarget } from "@/lib/codingImportRoots";

export const codingImportRoutes = apiRouter();

const BROWSE_RATE_LIMIT = { capacity: 30, refillPerSecond: 5 };

const BrowseResponse = z.object({
  host_id: z.string().describe("Always \"hub\" today; a second computer adds a root with its own host id."),
  path: z.string().describe("The relative path that was listed, empty for the projects folder itself."),
  folders: z.array(z.object({ name: z.string(), has_git: z.boolean() })).describe("Subfolders only, dot folders hidden, links skipped, at most 500."),
});
const browseR = createRoute({
  method: "get", path: "/browse", tags: ["Code"], summary: "List the subfolders of your projects folder, relative paths only", middleware: [requireAuth] as const,
  request: { query: z.object({ path: z.string().optional().describe("A relative path such as \"thermostat/firmware\"; empty lists the projects folder itself.") }) },
  responses: {
    200: { content: { "application/json": { schema: BrowseResponse } }, description: "The listing." },
    ...errorResponses({ 400: "The path is not valid", 401: "Not signed in", 403: "Not allowed", 404: "That folder is not there any more", 429: "Too many requests" }),
  },
});
codingImportRoutes.openapi(browseR, async (c) => {
  const person = c.get("person");
  if (!tryConsume(`code-import-browse:${person.id}`, BROWSE_RATE_LIMIT)) {
    return c.json({ error: "Too many requests. Wait a moment and browse again." }, 429);
  }
  const refusal = codingSessionRefusal(person);
  if (refusal) return c.json({ error: refusal }, 403);
  const { path } = c.req.valid("query");
  const target = resolveBrowseTarget(person.id, path);
  if (!target.ok) return c.json({ error: target.error }, target.status);
  return c.json({ host_id: "hub", path: target.relative, folders: listBrowseFolders(target.dir, person.id) }, 200);
});