// The Claude Code worker's own routes, /api/code/workers/claude-code: what the program offers before a session exists (options), and the model and effort
// chosen for a session. What the program offers is read from the program itself (lib/codingWorkers/claudeCodeOffer.ts, and the session's first turn), never listed here. Adults only, and only a person who connected their own Claude account; no route returns a login or a key.
import { logOfferState, outsideSetupState } from "@/lib/codingOutsideCredentials";
import { createRoute, z } from "@hono/zod-openapi";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOutsideAgentAudience } from "@/lib/audience";
import { replayAgentServing } from "@/lib/codingReplay";
import { replayWorkerOffer } from "@/lib/codingReplayFixtures";
import { acpChoicesOf, contextMeterOf, outsideCredentialReady, outsidePolicyRefusal, outsideSetupLine } from "@/lib/codingOutside";
import { getSessionRow, setWorkerChoice, workerChoiceOf } from "@/lib/codingSessions";
import { limitsFor } from "@/lib/codingAccounts";
import { CLAUDE_LIMIT_LABEL, claudeContextNote } from "@/lib/codingWorkers/claudeCode";
import { readClaudeOffer } from "@/lib/codingWorkers/claudeCodeOffer";
import type { PersonRow } from "@/types";
import { makeDir } from "@/lib/classFolders";

export const codingClaudeCodeRoutes = apiRouter();
const errors = { 400: "The request is not valid", 401: "Not signed in", 403: "Not allowed", 404: "Not found" };
const refusal = (person: PersonRow): string | null => !isOutsideAgentAudience(person) ? "Only adults can use an outside coding agent. Ask an adult in your home."
  : outsidePolicyRefusal(person.id, "claude-code") ? outsidePolicyRefusal(person.id, "claude-code")
  : !outsideCredentialReady(person.id, "claude-code") ? outsideSetupLine("claude-code") : null;

let offerSource: Parameters<typeof readClaudeOffer>[1] | null = null;
/** Tests point the offer at a stand-in adapter. */
export function __setClaudeOfferSourceForTests(source: Parameters<typeof readClaudeOffer>[1] | null): void { offerSource = source; }
/** The empty folder the program is started in to read its lists: one per person, used again each time, so asking often leaves nothing behind. */
const offerFolder = (personId: string): string => { const dir = join(tmpdir(), "maipai-claude-offer", personId.replace(/[^a-zA-Z0-9_-]/g, "_")); makeDir(dir, { recursive: true, mode: 0o700 }); return dir; };
/** Every window last reported for this person (5 hour, weekly), in the shape the Codex options route answers. A window the program did not report is not listed. */
const limitsOf = (person: PersonRow) => {
  const own = limitsFor(person).claude_code; if (!own) return null;
  const windows = ([["five_hour", 300, own.five_hour], ["seven_day", 10080, own.seven_day]] as const).flatMap(([window, window_minutes, w]) =>
    w ? [{ window, label: CLAUDE_LIMIT_LABEL[window]!, used_percent: w.used_percent, window_minutes, resets_at: w.resets_at }] : []);
  return { windows, exhausted: windows.some((w) => w.used_percent >= 100) };
};
const OfferChoice = z.object({ id: z.string(), name: z.string(), description: z.string().optional() });
const Limits = z.object({ windows: z.array(z.object({ window: z.string(), label: z.string(), used_percent: z.number(), window_minutes: z.number().nullable(), resets_at: z.string().nullable() })), exhausted: z.boolean() }).nullable();
const Offer = z.object({
  state: z.enum(["ready", "not_signed_in", "not_installed", "wrong_version", "not_responding"]),
  /** What went wrong and what to do when the state is not ready. */
  line: z.string().nullable(),
  models: z.array(OfferChoice), efforts: z.array(OfferChoice), current: z.object({ model: z.string().nullable(), effort: z.string().nullable() }), limits: Limits,
});
const optionsR = createRoute({
  method: "get", path: "/options", tags: ["Code"], summary: "The models, effort levels and usage limits Claude Code offers this person, read from the Claude Code program itself", middleware: [requireAuth] as const,
  request: { query: z.object({ fresh: z.enum(["1"]).optional() }) },
  responses: { 200: { content: { "application/json": { schema: Offer } }, description: "The program's own lists. A state other than ready comes with a line that says what to do." }, ...errorResponses(errors) },
});
codingClaudeCodeRoutes.openapi(optionsR, async (c) => {
  const person = c.get("person");
  if (replayAgentServing() && isOutsideAgentAudience(person)) return c.json(replayWorkerOffer("claude-code"), 200);
  // PREP-47: a provider the person set up always answers with a state and a reason; only the age gate and "not set up" are refusals.
  // A person the admin has not turned Claude Code on for is not offered it, so the picker never shows a choice the send would refuse.
  const off = outsidePolicyRefusal(person.id, "claude-code");
  if (off) { logOfferState("claude-code", "refused", off); return c.json({ error: off }, 403); }
  const setup = isOutsideAgentAudience(person) ? await outsideSetupState(person, "claude-code") : null;
  if (!setup?.setUp) { const no = refusal(person) ?? outsideSetupLine("claude-code"); logOfferState("claude-code", "refused", no); return c.json({ error: no }, 403); }
  if (setup.blocked) { logOfferState("claude-code", "not_installed", setup.blocked); return c.json({ state: "not_installed" as const, line: setup.blocked, models: [], efforts: [], current: { model: null, effort: null }, limits: null }, 200); }
  const offer = await readClaudeOffer(person.id, { ...(offerSource ?? { cwd: offerFolder(person.id) }), fresh: c.req.valid("query").fresh === "1" });
  if (offer.state !== "ready") logOfferState("claude-code", offer.state, offer.line);
  return c.json({ state: offer.state, line: offer.line, models: offer.models, efforts: offer.efforts, current: offer.current, limits: limitsOf(person) }, 200);
});

const sessionIdParam = z.object({ id: z.string().regex(/^csess-[a-z0-9]{6,}$/) });
const Choice = z.object({ id: z.string(), name: z.string() });
const View = z.object({
  model_id: z.string().nullable(), effort: z.string().nullable(),
  models: z.array(Choice), efforts: z.array(z.object({ id: z.string(), values: z.array(z.string()) })),
  context: z.object({ used: z.number(), size: z.number() }).nullable(), context_line: z.string().nullable(),
});
const own = (person: PersonRow, id: string): boolean => getSessionRow(person.id, id)?.worker === "claude-code";
const view = (id: string) => { const c = workerChoiceOf(id); const offered = acpChoicesOf(id); const meter = contextMeterOf(id); return { ...c, models: offered?.models ?? [], efforts: offered?.efforts ?? [], context: meter, context_line: claudeContextNote(meter) }; };

const getR = createRoute({ method: "get", path: "/sessions/{id}/choice", tags: ["Code"], summary: "The model and effort chosen for a Claude Code session, what the program offered, and its context meter", middleware: [requireAuth] as const,
  request: { params: sessionIdParam }, responses: { 200: { content: { "application/json": { schema: View } }, description: "The choice; null means the program's own default." }, ...errorResponses(errors) } });
codingClaudeCodeRoutes.openapi(getR, (c) => {
  const person = c.get("person"); const no = refusal(person); if (no) return c.json({ error: no }, 403);
  const { id } = c.req.valid("param");
  if (!own(person, id)) return c.json({ error: "That Claude Code session was not found. It may have been deleted." }, 404);
  return c.json(view(id), 200);
});
// The composer's mid-session change sends `model` (every worker's choice route takes the same two names); `model_id` is the older spelling.
const Body = z.object({ model: z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]*$/).optional(), model_id: z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]*$/).nullable().optional(), effort: z.string().max(60).regex(/^[A-Za-z0-9_-]+$/).nullable().optional() });
const putR = createRoute({ method: "put", path: "/sessions/{id}/choice", tags: ["Code"], summary: "Change the model or effort of a Claude Code session; it applies from the next message", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: View } }, description: "The choice after the change." }, ...errorResponses(errors) } });
codingClaudeCodeRoutes.openapi(putR, (c) => {
  const person = c.get("person"); const no = refusal(person); if (no) return c.json({ error: no }, 403);
  const { id } = c.req.valid("param"); const given = c.req.valid("json");
  const body = given.model && given.model_id === undefined ? { ...given, model_id: given.model } : given;
  if (!own(person, id)) return c.json({ error: "That Claude Code session was not found. It may have been deleted." }, 404);
  const offered = acpChoicesOf(id);
  if (body.model_id && offered?.models.length && !offered.models.some((m) => m.id === body.model_id)) return c.json({ error: "Claude Code does not offer that model. Pick one from the list." }, 400) as never;
  if (body.effort && offered?.efforts.length && !offered.efforts.some((e) => e.values.includes(body.effort!))) return c.json({ error: "Claude Code does not offer that effort level. Pick one from the list." }, 400) as never;
  setWorkerChoice(person.id, id, { ...("model_id" in body ? { model_id: body.model_id ?? null } : {}), ...("effort" in body ? { effort: body.effort ?? null } : {}) });
  return c.json(view(id), 200);
});
