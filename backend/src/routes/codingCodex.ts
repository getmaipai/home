// The Codex worker's own routes, /api/code/workers/codex. Thin: what Codex offers (models, effort levels, limits) is read from the adapter by lib/codingAcpCodex.ts,
// never listed here. Adults only, and only a person who set up their own Codex account: the same two checks that stand before every send. No route returns a login or a key.
import { logOfferState, outsideSetupState } from "@/lib/codingOutsideCredentials";
import { createRoute, z } from "@hono/zod-openapi";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOutsideAgentAudience } from "@/lib/audience";
import { replayAgentServing } from "@/lib/codingReplay";
import { replayWorkerOffer } from "@/lib/codingReplayFixtures";
import { codexChoiceOf, codexChoiceSteps, codexContextLine, codexLimitsFor, readCodexOffer, setCodexChoice } from "@/lib/codingAcpCodex";
import { contextMeterOf, outsideCredentialReady, outsidePolicyRefusal, outsideSetupLine } from "@/lib/codingOutside";
import { getSessionRow } from "@/lib/codingSessions";
import type { PersonRow } from "@/types";
import { makeDir } from "@/lib/classFolders";

export const codingCodexRoutes = apiRouter();
const errors = { 400: "The request is not valid", 401: "Not signed in", 403: "Not allowed", 404: "Not found" };
/** The three standing checks for an outside agent (age, the admin's per-person switch, their own account), said plainly. Null when the person may use Codex. */
const refusal = (person: PersonRow): string | null => !isOutsideAgentAudience(person) ? "Only adults can use an outside coding agent. Ask an adult in your home."
  : outsidePolicyRefusal(person.id, "codex") ? outsidePolicyRefusal(person.id, "codex")
  : !outsideCredentialReady(person.id, "codex") ? outsideSetupLine("codex") : null;
let offerSource: Parameters<typeof readCodexOffer>[1] | null = null;
/** Tests point the offer at a stand-in adapter. */
export function __setCodexOfferSourceForTests(source: Parameters<typeof readCodexOffer>[1] | null): void { offerSource = source; }
/** The empty folder the adapter is started in to read its lists: one per person, used again each time, so asking often leaves nothing behind. */
const offerFolder = (personId: string): string => { const dir = join(tmpdir(), "maipai-codex-offer", personId.replace(/[^a-zA-Z0-9_-]/g, "_")); makeDir(dir, { recursive: true, mode: 0o700 }); return dir; };
const offerFor = (person: PersonRow, fresh = false) => readCodexOffer(person.id, { ...(offerSource ?? { cwd: offerFolder(person.id) }), fresh });

const Choice = z.object({ id: z.string(), name: z.string(), description: z.string().optional() });
const Limits = z.object({ windows: z.array(z.object({ window: z.string(), label: z.string(), used_percent: z.number(), window_minutes: z.number().nullable(), resets_at: z.string().nullable() })), exhausted: z.boolean() }).nullable();
const Offer = z.object({
  state: z.enum(["ready", "not_signed_in", "offline", "not_installed", "wrong_version", "not_responding"]),
  /** What went wrong and what to do when the state is not ready. */
  line: z.string().nullable(),
  models: z.array(Choice), efforts: z.array(Choice), current: z.object({ model: z.string().nullable(), effort: z.string().nullable() }), limits: Limits,
});
const optionsR = createRoute({
  method: "get", path: "/options", tags: ["Code"], summary: "The models, effort levels and limits Codex offers this person, read from the Codex program itself", middleware: [requireAuth] as const,
  request: { query: z.object({ fresh: z.enum(["1"]).optional() }) },
  responses: { 200: { content: { "application/json": { schema: Offer } }, description: "Codex's own lists. A state other than ready comes with a line that says what to do." }, ...errorResponses(errors) },
});
codingCodexRoutes.openapi(optionsR, async (c) => {
  const person = c.get("person");
  if (replayAgentServing() && isOutsideAgentAudience(person)) return c.json(replayWorkerOffer("codex"), 200);
  // PREP-47: a provider the person set up always answers with a state and a reason; only the age gate, the admin's switch and "not set up" are refusals.
  // A person the admin has not turned Codex on for is not offered it, so the picker never shows a choice the send would refuse.
  const off = outsidePolicyRefusal(person.id, "codex");
  if (off) { logOfferState("codex", "refused", off); return c.json({ error: off }, 403); }
  const setup = isOutsideAgentAudience(person) ? await outsideSetupState(person, "codex") : null;
  if (!setup?.setUp) { const no = refusal(person) ?? outsideSetupLine("codex"); logOfferState("codex", "refused", no); return c.json({ error: no }, 403); }
  if (setup.blocked) { logOfferState("codex", "not_installed", setup.blocked); return c.json({ state: "not_installed" as const, line: setup.blocked, models: [], efforts: [], current: { model: null, effort: null }, limits: null }, 200); }
  const offer = await offerFor(person, c.req.valid("query").fresh === "1");
  if (offer.state !== "ready") logOfferState("codex", offer.state, offer.line);
  // A turn reads the limits more recently than a remembered offer does: the newest reading is the one shown.
  const limits = offer.state === "ready" ? codexLimitsFor(person.id)?.limits ?? offer.limits : offer.limits;
  return c.json({ state: offer.state, line: offer.line, models: offer.options.models, efforts: offer.options.efforts, current: { model: offer.options.current.model, effort: offer.options.current.effort }, limits }, 200);
});

const sessionIdParam = z.object({ id: z.string().regex(/^csess-[a-z0-9]{6,}$/) });
const ChoiceView = z.object({ model: z.string().nullable(), effort: z.string().nullable(), context: z.object({ used: z.number(), size: z.number() }).nullable(), context_line: z.string().nullable() });
const view = (person: PersonRow, id: string) => { const choice = codexChoiceOf(person.id, id); const meter = contextMeterOf(id); return { model: choice.model ?? null, effort: choice.effort ?? null, context: meter, context_line: codexContextLine(meter) }; };
const ownCodexSession = (person: PersonRow, id: string): boolean => getSessionRow(person.id, id)?.worker === "codex";

const choiceGetR = createRoute({
  method: "get", path: "/sessions/{id}/choice", tags: ["Code"], summary: "The model and effort chosen for a Codex session, and its context meter", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: ChoiceView } }, description: "The choice; null means Codex's own default." }, ...errorResponses(errors) },
});
codingCodexRoutes.openapi(choiceGetR, (c) => {
  const person = c.get("person"); const no = refusal(person); if (no) return c.json({ error: no }, 403);
  const { id } = c.req.valid("param");
  if (!ownCodexSession(person, id)) return c.json({ error: "That Codex session was not found. It may have been deleted." }, 404);
  return c.json(view(person, id), 200);
});

const choicePutR = createRoute({
  method: "put", path: "/sessions/{id}/choice", tags: ["Code"], summary: "Choose the model and effort for a Codex session; it applies at the next message", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ model: z.string().min(1).max(100).optional(), effort: z.string().min(1).max(40).optional() }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: ChoiceView } }, description: "The stored choice." }, ...errorResponses(errors) },
});
codingCodexRoutes.openapi(choicePutR, async (c) => {
  const person = c.get("person"); const no = refusal(person); if (no) return c.json({ error: no }, 403);
  const { id } = c.req.valid("param"); const body = c.req.valid("json");
  if (!ownCodexSession(person, id)) return c.json({ error: "That Codex session was not found. It may have been deleted." }, 404);
  const offer = await offerFor(person);
  if (offer.state !== "ready") return c.json({ error: offer.line ?? "Codex is not ready. Try again in a moment." }, 400);
  // Only what Codex itself offers can be chosen. The comparison is against nothing current, so an unchanged value is still checked.
  const checked = codexChoiceSteps({ ...offer.options, current: { ...offer.options.current, model: null, effort: null } }, body);
  if (checked.problem) return c.json({ error: checked.problem }, 400);
  setCodexChoice(person.id, id, body);
  return c.json(view(person, id), 200);
});
