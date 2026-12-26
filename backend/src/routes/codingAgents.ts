// The outside coding agents, read only: /api/code/agents. Says where each program stands (installed, not installed yet, broken) and what to do. Home installs nothing:
// an admin installs the parts with the Stack. Anyone signed in may read it (the Code app says why an agent is unavailable).
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { agentInstallStatus, syncAgentsIssue } from "@/lib/codingAgentInstall";

export const codingAgentsRoutes = apiRouter();
const Status = z.object({
  state: z.enum(["not_installed", "ready", "wrong_version", "broken"]),
  line: z.string().nullable(),
  action: z.null(),
  description: z.string(),
  workers: z.array(z.object({ worker: z.enum(["claude-code", "codex", "fence", "gitleaks"]), name: z.string(), pinned: z.string().nullable(), installed: z.string().nullable(), ok: z.boolean() })),
});
const statusR = createRoute({
  method: "get", path: "/", tags: ["Code"], summary: "Whether the Codex and Claude Code helpers, their sandbox and the secret check are installed on this home", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: Status } }, description: "Status in plain words; line says what to do when not ready." }, ...errorResponses({ 401: "Not signed in" }) },
});
codingAgentsRoutes.openapi(statusR, (c) => {
  const status = agentInstallStatus();
  syncAgentsIssue(status);
  return c.json({ state: status.state, line: status.line, action: null, description: status.description, workers: status.workers }, 200);
});
