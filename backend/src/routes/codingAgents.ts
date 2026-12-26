// The outside coding agents add-on, /api/code/agents. Thin: status and the one install/update action, both from lib/codingAgentInstall.ts.
// Anyone signed in may read the status (the Code app says why an agent is unavailable); only an owner or admin may install, because it downloads files to the hub.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth, requireRole } from "@/middleware/auth";
import { agentInstallStatus, installAgents, syncAgentsIssue } from "@/lib/codingAgentInstall";

export const codingAgentsRoutes = apiRouter();
const Status = z.object({
  state: z.enum(["not_installed", "ready", "wrong_version", "broken", "installing", "failed"]),
  line: z.string().nullable(),
  action: z.enum(["install", "update"]).nullable(),
  description: z.string(),
  workers: z.array(z.object({ worker: z.enum(["claude-code", "codex", "fence", "gitleaks"]), name: z.string(), pinned: z.string(), installed: z.string().nullable(), ok: z.boolean() })),
});
const view = (s: ReturnType<typeof agentInstallStatus>) => ({ state: s.state, line: s.line, action: s.action, description: s.description, workers: s.workers });
const errors = { 401: "Not signed in", 403: "Not allowed" };

const statusR = createRoute({
  method: "get", path: "/", tags: ["Code"], summary: "Whether the Codex and Claude Code helpers are installed on this home, and the one action that fixes it", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: Status } }, description: "Status in plain words; line says what to do when not ready." }, ...errorResponses(errors) },
});
codingAgentsRoutes.openapi(statusR, (c) => { const status = agentInstallStatus(); syncAgentsIssue(status); return c.json(view(status), 200); });

const installR = createRoute({
  method: "post", path: "/install", tags: ["Code"], summary: "Install or update the Codex and Claude Code helpers into the hub's own folder", middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: Status } }, description: "The status after the install finished (or failed, with a line saying what to do)." }, ...errorResponses(errors) },
});
codingAgentsRoutes.openapi(installR, async (c) => { const status = await installAgents(); syncAgentsIssue(status); return c.json(view(status), 200); });
