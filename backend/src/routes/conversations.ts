import { type Context } from "hono";
import { resolvePersona } from "@/lib/persona";
import { mayUseCompanion } from "@/lib/companionsApp";
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, emptyJsonBodyAsObject, errorResponses, idParamSchema, respond, refuseWith } from "@/lib/openapi";
import { Conversation } from "@maipai/spec/gen/ts/conversation.js";
import { ReplyFeedback } from "@maipai/spec/gen/ts/reply-feedback.js";
import { TurnArtifact } from "@maipai/spec/gen/ts/turn-artifact.js";
import { requireAuth } from "@/middleware/auth";
import { db, sqlite } from "@/db";
import { conversationTurns, replyFeedback, conversations, codingSessions } from "@/db/schema";
import { and, eq, inArray, ne } from "drizzle-orm";
import { canAccessPerson } from "@/lib/access";
import { chatUsage } from "@/lib/chatUsage";
import { projectDocument } from "@/lib/composer";
import { speakerAgeBand } from "@/lib/ageBand";
import { canGenerateFollowUpSuggestions, generateFollowUpSuggestions } from "@/lib/followUpSuggestions";
import { nextHlc } from "@/lib/hlc";
import { newReplyFeedbackId } from "@/lib/id";
import { FlagKindsSchema } from "@/lib/feedbackDraftCases";
import {
  list,
  exportPerson,
  listTemporaryConversations,
  discardTemporarySessions,
  resumeConversation,
  createConversation,
  getConversation,
  listConversationTurns,
  listConversationTurnsPage,
  listConversationPage,
  LEGACY_LIST_CAP,
  CONVERSATION_PAGE_MAX,
  TURN_PAGE_MAX,
  PageCursorError,
  isTemporaryConversation,
  getPendingAsk,
  updateConversationTitle,
  updateConversationArchived,
  updateConversationFolder,
  updateConversationMode,
  updateConversationCompanion,
  updateConversationSettings,
  updateConversationPlacement,
  deleteConversationById,
  chatMediaFiles,
  batchDeleteConversations,
  clearConversations,
  chooseConversationTurn,
  workspaceReadableBy,
  forkConversationAtTurn,
  type ConversationOpResult,
} from "@/lib/conversationHistory";
import { CHAT_SEARCH_MAX_RESULTS, CHAT_SEARCH_MIN_CHARS, searchChats } from "@/lib/conversationSearch";
import { exportConversation, parseExportFormat } from "@/lib/conversationExport";
import { recallEpisodes } from "@/lib/episodes";
import { ensureConversationTitleScheduled, ensureProvisionalTitle } from "@/lib/conversationTitle";
import { embedQueryForRecall } from "@/lib/memory";
import { getDeviceById } from "@/lib/devices";
import { robotCompanionOf } from "@/lib/robotCompanion";
import { resolvePersona as resolvePersonaRecord } from "@/lib/persona";
import type { AppEnv, PersonRow } from "@/types";
import type { Surface } from "@/lib/turnShared";
import { apiError } from "@/lib/apiErrorCopy";
import { audienceBand } from "@/lib/audience";
import { isNull } from "drizzle-orm";
import { ensureWorkspaceConversationsFor, mirrorConversationToSession } from "@/lib/codeWorkspaceConversations";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { CreateCodingSessionInput, CodingSessionError, createCodingSession } from "@/lib/codingSessions";
import { queueFirstCodingMessage, startFirstCodingMessage, queuedMessages, sendMessage as sendCodingMessage, cancelQueuedMessage, sendNow as sendCodingNow, activeTurnOf, turnQueueLine } from "@/lib/codingTurns";
import { codingReadiness, readinessLineFor } from "@/lib/codingReadiness";
import { isOwnerOrAdmin } from "@/lib/access";
import { workspaceSessionsInTrash } from "@/lib/codeDeletionFollows";

export const conversationsRoutes = apiRouter();

// coding_session_id belongs to the Home conversation payload, while the
// pinned Conversation schema is intentionally strict and shared externally.
function withoutWorkspaceKey(conversation: Conversation & { coding_session_id?: string | null }): Conversation {
  const record = { ...conversation } as Record<string, unknown>;
  delete record.coding_session_id;
  delete record.coding_session_state;
  return record as unknown as Conversation;
}

// list() enforces the real visibility rule (self, or owner/admin for a
// child) internally and returns an empty result rather than an error for
// anyone else's target: a household member asking for someone they can't
// see gets "nothing here," matching memory.ts's list()/recall() browsing
// precedent. export is a privileged single-target action (memory.ts's own
// exportPerson() precedent), so it returns a real 403 instead.

// Session A step 3: GET / now lists the actor's conversation THREADS
// (the contract's new shape). The pre-existing flat-turn-list behaviour
// moves to GET /turns unchanged. NOTE (found by this step's own code
// review, 2026-09-05): frontend/src/apps/chat/ChatPage.tsx's history
// load calls plain `/api/conversations` today and expects the OLD flat-
// turn-list shape - this is a REAL, LIVE break for the shipped chat UI,
// not just a latent one, until Session B repoints that one call to
// `/api/conversations/turns` (see docs/dev.md's frontend note for the
// full list of what else needs updating).
conversationsRoutes.get("/", requireAuth, async (c) => {
  const actor = c.get("person");
  if ((!c.req.query("person") || c.req.query("person") === actor.id) && !c.req.query("temporary")) {
    try { ensureWorkspaceConversationsFor(actor); }
    catch { console.error(`[conversations] workspace ensure failed actor=${actor.id} created=0`); }
  }
  const person = c.req.query("person");
  const query = c.req.query("q");
  // HOME-UI-02e: was `query ? undefined : person` - a search query
  // silently discarded whatever person was being viewed, sending an
  // admin who typed a search while viewing a child's own thread list
  // back to searching their own conversations instead, with nothing on
  // screen saying so. `listConversations` itself already scopes the
  // search to whichever target `personId` names (`target = personId ??
  // actor.id`, conversationHistory.ts), so there was never a reason to
  // drop it here.
  const archived = c.req.query("archived");
  const requestedPlacement = c.req.query("placement");
  const placement = requestedPlacement === "side" || requestedPlacement === "all" ? requestedPlacement : "chat";
  const kind = c.req.query("kind");
  if (kind !== undefined && kind !== "workspace") return c.json({ error: "The kind must be workspace. Leave it out to list every chat." }, 400);
  // CODE-09 (C30): `needs_you=1` keeps only the sessions that wait on the owner, server side, with the same gate and cursor. Any other value, or the flag on a plain chat list, is refused.
  // `view=code` is the Code list's own opt-in to the row fields, the totals and the filter; every other caller of kind=workspace gets the list it always got.
  const view = c.req.query("view");
  if (view !== undefined && (view !== "code" || kind !== "workspace")) return c.json({ error: "view=code goes with kind=workspace. Leave it out to list every chat." }, 400);
  const needsYou = c.req.query("needs_you");
  if (needsYou !== undefined && (needsYou !== "1" || view !== "code")) return c.json({ error: "needs_you=1 goes with kind=workspace and view=code. Leave it out to list every chat." }, 400);
  const options = { archived: archived === "include" || archived === "only" ? archived : "exclude", placement, ...(kind === "workspace" ? { kind: "workspace" as const } : {}), ...(view === "code" ? { view: "code" as const } : {}), ...(needsYou === "1" ? { needsYou: true } : {}) } as const;
  // CHAT-18: with `limit` the answer is one cursor page, `{ items, next_cursor }` (the chat list asks for 30). Without it the
  // plain array of today, capped at the newest LEGACY_LIST_CAP chats.
  const limitParam = c.req.query("limit");
  if (limitParam === undefined) {
    if (c.req.query("cursor") !== undefined) return c.json({ error: "A cursor needs a limit. Add limit=30." }, 400);
    return c.json(listConversationPage(actor, person, query, options, { limit: LEGACY_LIST_CAP }).items);
  }
  const limit = pageLimit(limitParam, CONVERSATION_PAGE_MAX);
  if (limit === null) return c.json({ error: `The limit must be a whole number from 1 to ${CONVERSATION_PAGE_MAX}.` }, 400);
  try {
    const page = listConversationPage(actor, person, query, options, { limit, cursor: c.req.query("cursor") || null });
    // CODE-09 (C33): the totals ride only on an owner's own Code list and only when it has sessions; a refused person's body is the bare empty page.
    return c.json({ items: page.items, next_cursor: page.nextCursor, ...(page.totals ? { needs_you_total: page.totals.needsYou, archived_total: page.totals.archived } : {}) });
  } catch (error) {
    if (error instanceof PageCursorError) return c.json({ error: error.message }, 400);
    throw error;
  }
});

conversationsRoutes.get("/incognito", requireAuth, async (c) => {
  const actor = c.get("person");
  const incognitoPlacement = c.req.query("placement");
  return c.json(listTemporaryConversations(actor, c.req.query("person"), incognitoPlacement === "side" || incognitoPlacement === "all" ? incognitoPlacement : "chat"));
});

conversationsRoutes.post("/incognito/discard", requireAuth, async (c) => {
  const actor = c.get("person");
  const target = c.req.query("person") ?? actor.id;
  if (!canAccessPerson(actor, target)) return c.json({ error: "Person not found" }, 404);
  return c.json({ discarded: discardTemporarySessions(target) });
});

conversationsRoutes.get("/turns", requireAuth, async (c) => {
  const actor = c.get("person");
  const person = c.req.query("person");
  return c.json(list(actor, person));
});

const followUpSuggestionsResponse = z.object({ kind: z.enum(["answers", "followups"]).default("followups"), suggestions: z.array(z.object({ prompt: z.string() })) });
const followUpSuggestionsRoute = createRoute({
  method: "post",
  path: "/turns/{id}/follow-up-suggestions",
  tags: ["Conversations"],
  summary: "Generate follow-up suggestions for a completed chat turn",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "turn-example123") },
  responses: {
    200: { content: { "application/json": { schema: followUpSuggestionsResponse } }, description: "Suggestions for an eligible adult chat turn, or an empty list." },
    ...errorResponses({ 401: "Sign in first", 404: "Turn not found or not visible" }),
  },
});

conversationsRoutes.openapi(followUpSuggestionsRoute, async (c) => {
  const actor = c.get("person");
  const turn = visibleTurn(actor, c.req.valid("param").id);
  // An administrator may inspect a household member's turns, but must not
  // trigger a model call over another person's words.
  if (!turn || turn.personId !== actor.id) return c.json({ error: "turn not found" }, 404);
  if (!turn.conversationId || isTemporaryConversation(turn.conversationId) || !canGenerateFollowUpSuggestions(actor, turn)) return c.json({ kind: "followups" as const, suggestions: [] }, 200);
  // A parked confirmation is answered only on its approval card; a model-written "Yes" chip must never resume it.
  const result = await generateFollowUpSuggestions(turn.userText, turn.replyText, undefined, getPendingAsk(turn.conversationId) === null);
  return c.json(result, 200);
});

conversationsRoutes.post("/turns/:id/choose", requireAuth, async (c) => {
  const result = chooseConversationTurn(c.get("person"), c.req.param("id"));
  if (!result.ok) return refuseWith(c, result);
  return c.json({ turn_id: result.value.id, parent_turn_id: result.value.parentTurnId, branch_chosen: result.value.branchChosen });
});

conversationsRoutes.post("/turns/:id/fork", requireAuth, async (c) => {
  const result = forkConversationAtTurn(c.get("person"), c.req.param("id"));
  if (!result.ok) return refuseWith(c, result);
  return c.json(result.value, 201);
});

conversationsRoutes.get("/export", requireAuth, async (c) => {
  const actor = c.get("person");
  const person = c.req.query("person") ?? actor.id;
  const result = exportPerson(actor, person);
  if (!result.ok) return refuseWith(c, result);
  return c.json(result.value);
});

// PROJECTS-01a: converted to @hono/zod-openapi when touched. The body
// fields stay loosely typed here so each keeps its own, already tested,
// error message from the checks below.
const CreateConversationBody = z.object({
  surface: z.string().optional().describe("Where the chat happens; defaults to chat."),
  placement: Conversation.shape.placement.optional().describe("Where the conversation is shown; defaults to Chat."),
  companion_id: z.string().nullable().optional().describe("The companion for this chat."),
  device_id: z.string().optional().describe("A robot this side chat is about."),
  mode: z.unknown().optional().describe("chat, research or temporary."),
  carry_from: z.unknown().optional().describe("A conversation id whose summary seeds this chat (THIN-3G)."),
  folder_id: z.unknown().optional().describe("A project (chat folder) id to start the chat inside (PROJECTS-01a). Never for a temporary chat."),
});

const createConversationRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Conversations"],
  summary: "Start a conversation",
  middleware: [requireAuth, emptyJsonBodyAsObject] as const,
  request: { body: { required: false, content: { "application/json": { schema: CreateConversationBody } } } },
  responses: {
    201: { content: { "application/json": { schema: Conversation } }, description: "The new conversation." },
    ...errorResponses({ 400: "Bad surface, placement, mode, carry_from or folder_id", 401: "Sign in first", 403: "Not available", 404: "carry_from not found" }),
  },
});

conversationsRoutes.openapi(createConversationRoute, (c) => {
  const actor = c.get("person");
  const body = (c.req.valid("json") ?? {}) as { surface?: Surface; placement?: Conversation["placement"]; companion_id?: string | null; device_id?: string; mode?: unknown; carry_from?: unknown; folder_id?: unknown };
  const mode = body.mode === undefined ? undefined : Conversation.shape.mode.safeParse(body.mode);
  if (mode && !mode.success) return c.json({ error: "invalid conversation mode" }, 400);
  if (body.carry_from !== undefined && body.carry_from !== null && typeof body.carry_from !== "string") return c.json({ error: "carry_from must be a conversation id" }, 400);
  if (body.folder_id !== undefined && body.folder_id !== null && typeof body.folder_id !== "string") return c.json({ error: "folder_id must be a project id" }, 400);
  if (body.companion_id !== undefined && body.companion_id !== null && typeof body.companion_id !== "string") return c.json(apiError("companion_choose"), 400);
  if (body.device_id !== undefined) {
    const device = getDeviceById(body.device_id);
    const assigned = device?.kind === "robot" ? robotCompanionOf(device.id) : null;
    if (body.placement !== "side" || body.surface && body.surface !== "chat" || !assigned || !mayUseCompanion(actor, resolvePersonaRecord(assigned.id))) return c.json(apiError("companion_robot_unavailable"), 403);
    if (body.companion_id !== assigned.id) return c.json({ error: "That is not this robot's companion." }, 400);
  }
  if (typeof body.companion_id === "string" && (resolvePersona(body.companion_id).id !== body.companion_id || !mayUseCompanion(actor, resolvePersona(body.companion_id)))) return c.json(apiError("companion_unavailable"), 403);
  // THIN-3G: carry_from seeds the new chat with that chat's summary.
  // PROJECTS-01a: folder_id starts the chat inside one of the person's projects.
  const result = createConversation(actor, { surface: body.surface, placement: body.placement, companionId: body.companion_id, mode: mode?.data, carryFrom: (body.carry_from as string | null | undefined) ?? null, folderId: (body.folder_id as string | null | undefined) ?? null, deviceId: body.device_id ?? null });
  if (!result.ok) return respond(c, result);
  return c.json(withoutWorkspaceKey(result.value), 201);
});

// The two static routes above (/turns, /export) are registered before
// this dynamic /:id family so they aren't shadowed by it - Hono matches
// route definition order, and "export"/"turns" would otherwise parse as
// a conversation id.
conversationsRoutes.post("/batch-delete", requireAuth, async (c) => {
  const actor = c.get("person");
  const parsed = z.object({ ids: z.array(z.string().min(1)).max(200) }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: "Send up to 200 conversation ids." }, 400);
  const body = parsed.data;
  return c.json(batchDeleteConversations(actor, body.ids));
});

conversationsRoutes.post("/clear", requireAuth, async (c) => {
  const actor = c.get("person");
  return c.json(clearConversations(actor));
});

// Registered before the "/:id" routes on purpose: Hono matches in
// registration order, and "/search" would otherwise be read as an id.
const SearchQuerySchema = z.object({
  q: z.string().min(1).describe("Search query"),
  limit: z.coerce.number().int().min(1).max(20).default(5).describe("Results to return"),
});

// ELEMENTS-ADOPT-02: `reasons` and `note` are the "What went wrong?" form
// (the kit's feedback-dialog). Both optional, so an older client's
// one-tap body is unchanged.
// Their spec defaults are dropped here so an absent field stays absent and
// a plain one-tap down can keep the details already saved.
const FeedbackBodySchema = ReplyFeedback.pick({ verdict: true, reason: true }).extend({
  reasons: ReplyFeedback.shape.reasons.unwrap().optional(),
  note: ReplyFeedback.shape.note.unwrap().optional(),
  // CHAT-22: the kinds picked when reporting a problem with a reply.
  flag_kinds: FlagKindsSchema.optional(),
});

function storedReasons(raw: string): NonNullable<ReplyFeedback["reasons"]> {
  try {
    const parsed = ReplyFeedback.shape.reasons.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function toReplyFeedback(row: typeof replyFeedback.$inferSelect) {
  return ReplyFeedback.parse({
    id: row.id,
    turn_id: row.turnId,
    person_id: row.personId,
    verdict: row.verdict,
    reason: row.reason,
    reasons: storedReasons(row.reasons),
    note: row.note,
    source: row.source,
    created_at: row.createdAt,
    hlc: row.hlc,
  });
}

const feedbackRouteRequest = {
  params: idParamSchema("id", "turn-example123"),
  body: { content: { "application/json": { schema: FeedbackBodySchema } } },
};

const feedbackResponses = {
  200: { content: { "application/json": { schema: ReplyFeedback.nullable() } }, description: "The current person's label, or null when this turn has not been rated." },
  ...errorResponses({ 400: "Invalid feedback, or a child supplied a reason or a note", 401: "Sign in first", 404: "Turn not found or not visible" }),
};

const getFeedbackRoute = createRoute({
  method: "get",
  path: "/turns/{id}/feedback",
  tags: ["Conversations"],
  summary: "Read my label for an assistant turn",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "turn-example123") },
  responses: feedbackResponses,
});

const postFeedbackRoute = createRoute({
  method: "post",
  path: "/turns/{id}/feedback",
  tags: ["Conversations"],
  summary: "Label an assistant turn",
  middleware: [requireAuth] as const,
  request: feedbackRouteRequest,
  responses: feedbackResponses,
});

// FEEDBACK-CANCEL-01: tapping the lit thumb again takes the rating back.
// It removes this person's one row (rating, reasons and note together), so
// the weekly label export and every reader see an unrated turn.
const deleteFeedbackRoute = createRoute({
  method: "delete",
  path: "/turns/{id}/feedback",
  tags: ["Conversations"],
  summary: "Clear my label for an assistant turn",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "turn-example123") },
  responses: {
    200: { content: { "application/json": { schema: z.null() } }, description: "Cleared (null), whether or not a label existed." },
    ...errorResponses({ 401: "Sign in first", 404: "Turn not found or not visible" }),
  },
});

const documentRoute = createRoute({
  method: "get",
  path: "/turns/{id}/document",
  tags: ["Conversations"],
  summary: "Read the details document for an assistant turn",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "turn-example123") },
  responses: {
    200: { content: { "application/json": { schema: TurnArtifact } }, description: "The validated details document." },
    ...errorResponses({ 401: "Sign in first", 404: "Turn or details document not found" }),
  },
});

function visibleTurn(actor: PersonRow, id: string) {
  const turn = db.select().from(conversationTurns).where(eq(conversationTurns.id, id)).get();
  if (!turn || !canAccessPerson(actor, turn.personId)) return null;
  return turn;
}

conversationsRoutes.openapi(getFeedbackRoute, (c) => {
  const actor = c.get("person");
  const turn = visibleTurn(actor, c.req.valid("param").id);
  if (!turn) return c.json({ error: "turn not found" }, 404);
  const row = db
    .select()
    .from(replyFeedback)
    .where(and(eq(replyFeedback.turnId, turn.id), eq(replyFeedback.personId, actor.id)))
    .get();
  return c.json(row ? toReplyFeedback(row) : null, 200);
});

conversationsRoutes.openapi(postFeedbackRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const turn = visibleTurn(actor, id);
  if (!turn) return c.json({ error: "turn not found" }, 404);
  const body = c.req.valid("json");
  const reasons = body.reasons ?? [];
  // A note that is only whitespace is no note.
  const note = body.note?.trim() ? body.note.trim() : null;
  // The child band never exposes or stores a reason or a note (FEED-01,
  // ELEMENTS-ADOPT-02). The band is the stricter of role and birthdate
  // (speakerAgeBand), so a person whose birthdate makes them a child is
  // refused too, whatever their role.
  if (speakerAgeBand(actor, new Date()) === "child" && (body.reason !== null || reasons.length > 0 || note !== null)) {
    return c.json({ error: "child-band feedback cannot include a reason or a note" }, 400);
  }
  // Reasons and a note only explain a down rating; an up rating clears them.
  const down = body.verdict === "down";
  const existing = db
    .select()
    .from(replyFeedback)
    .where(and(eq(replyFeedback.turnId, id), eq(replyFeedback.personId, actor.id)))
    .get();
  // A plain one-tap down (the thumbs again, or an older client) carries no
  // details: it keeps the reasons and note already saved for this reply
  // rather than wiping them. Only an up rating or details sent explicitly
  // replace them.
  const keepDetails = down && body.reasons === undefined && body.note === undefined && body.flag_kinds === undefined && body.reason === null && existing?.verdict === "down";
  const flagKinds = down ? (keepDetails && existing ? existing.flagKinds : JSON.stringify(body.flag_kinds ?? [])) : "[]";
  const keptReasons = keepDetails && existing ? storedReasons(existing.reasons) : reasons;
  const keptNote = keepDetails && existing ? existing.note : note;
  const keptReason = keepDetails && existing ? existing.reason : (body.reason ?? reasons[0] ?? null);
  const now = new Date().toISOString();
  const parsed = ReplyFeedback.parse({
    id: existing?.id ?? newReplyFeedbackId(),
    turn_id: id,
    person_id: actor.id,
    verdict: body.verdict,
    reason: down ? keptReason : null,
    reasons: down ? keptReasons : [],
    note: down ? keptNote : null,
    source: `api:${actor.id}`,
    created_at: now,
    hlc: nextHlc(),
  });
  db.insert(replyFeedback)
    .values({
      id: parsed.id,
      turnId: parsed.turn_id,
      personId: parsed.person_id,
      verdict: parsed.verdict,
      reason: parsed.reason,
      reasons: JSON.stringify(parsed.reasons),
      note: parsed.note,
      flagKinds,
      source: parsed.source,
      createdAt: parsed.created_at,
      hlc: parsed.hlc,
    })
    .onConflictDoUpdate({
      target: [replyFeedback.turnId, replyFeedback.personId],
      set: {
        verdict: parsed.verdict,
        reason: parsed.reason,
        reasons: JSON.stringify(parsed.reasons),
        note: parsed.note,
        flagKinds,
        source: parsed.source,
        createdAt: parsed.created_at,
        hlc: parsed.hlc,
      },
    })
    .run();
  const saved = db
    .select()
    .from(replyFeedback)
    .where(and(eq(replyFeedback.turnId, id), eq(replyFeedback.personId, actor.id)))
    .get()!;
  return c.json(toReplyFeedback(saved), 200);
});

conversationsRoutes.openapi(deleteFeedbackRoute, (c) => {
  const actor = c.get("person");
  const turn = visibleTurn(actor, c.req.valid("param").id);
  if (!turn) return c.json({ error: "turn not found" }, 404);
  db.delete(replyFeedback)
    .where(and(eq(replyFeedback.turnId, turn.id), eq(replyFeedback.personId, actor.id)))
    .run();
  return c.json(null, 200);
});

conversationsRoutes.openapi(documentRoute, (c) => {
  const actor = c.get("person");
  const turn = visibleTurn(actor, c.req.valid("param").id);
  if (!turn || !turn.document) return c.json({ error: "document not found" }, 404);
  try {
    const parsed = TurnArtifact.safeParse(JSON.parse(turn.document));
    if (!parsed.success || parsed.data.turn_id !== turn.id) return c.json({ error: "document not found" }, 404);
    // COMP-01d: the stored artifact is the adult document. A child gets the
    // same bounded content after the shared projection removes every source
    // link, so the details pane cannot disclose an external citation.
    const projected = projectDocument(parsed.data, speakerAgeBand(actor, new Date()));
    if (!projected) return c.json({ error: "document not found" }, 404);
    return c.json(projected as typeof parsed.data, 200);
  } catch {
    return c.json({ error: "document not found" }, 404);
  }
});

const EpisodeSchema = z.object({
  turn_id: z.string().describe("The turn this was said in"),
  conversation_id: z.string().nullable().describe("The conversation that turn belongs to"),
  created_at: z.string().describe("When it was said (ISO 8601)"),
  speaker: z.enum(["user", "assistant"]).describe("Who said it: you, or the assistant"),
  text: z.string().describe("What was said, verbatim"),
  paired_text: z.string().describe("The other side of the same turn"),
  score: z.number().describe("Fused relevance rank score; higher is more relevant"),
});

const searchRoute = createRoute({
  method: "get",
  path: "/search",
  tags: ["Conversations"],
  summary: "Search episode history across conversations",
  middleware: [requireAuth] as const,
  request: { query: SearchQuerySchema },
  responses: {
    200: { content: { "application/json": { schema: z.array(EpisodeSchema) } }, description: "Recalled episodes ranked by relevance." },
    ...errorResponses({ 401: "Sign in first" }),
  },
});

conversationsRoutes.openapi(searchRoute, async (c) => {
  const actor = c.get("person");
  const { q, limit } = c.req.valid("query");
  // The turn engine passes its own utterance vector; a search request
  // has none yet, so it embeds once here (undefined when the embed
  // engine is down, in which case lexical recall alone answers).
  const vector = await embedQueryForRecall(q);
  // #88: the history view keeps what was said; RECALL-02b: both sides,
  // the side that matched returned verbatim (a person searching their
  // history wants the hub's answers too; the prompt's own recall reads
  // the person's side only).
  const results = recallEpisodes(actor, q, vector, { limit, includeSuperseded: true, sides: "both" });
  return c.json(
    results.map((m) => ({
      turn_id: m.episode.turnId,
      conversation_id: m.episode.conversationId ?? null,
      created_at: m.episode.createdAt,
      speaker: m.episode.speaker,
      text: m.episode.text,
      paired_text: m.pairedText,
      score: m.score,
    })),
    200,
  );
});

// CHAT-19: search inside chats. The plain `/search` above recalls episodes for the model's own
// memory and keeps its shape; the chat history search box reads this one.
const ChatSearchQuerySchema = z.object({
  q: z.string().min(1).describe("Words to find; every word must match"),
  limit: z.coerce.number().int().min(1).default(CHAT_SEARCH_MAX_RESULTS).describe("Messages per page (at most 30)"),
  offset: z.coerce.number().int().min(0).default(0).describe("Where the next page starts (from next_offset)"),
  conversation_id: z.string().min(1).optional().describe("Search inside this one chat of yours only (find in session); no chat titles come back"),
});
const SnippetPartSchema = z.object({ text: z.string(), match: z.boolean().describe("True for the words that matched") });
const ChatSearchResultSchema = z.object({
  chats: z.array(z.object({ id: z.string(), title: z.string().nullable(), archived: z.boolean(), updated_at: z.string() })).describe("Chats whose title matches (first page only)"),
  messages: z.array(z.object({
    conversation_id: z.string(),
    conversation_title: z.string().nullable(),
    archived: z.boolean().describe("The chat is archived"),
    turn_id: z.string(),
    message_id: z.string().describe("The id the thread draws this message with"),
    speaker: z.enum(["user", "assistant"]),
    created_at: z.string(),
    snippet: z.array(SnippetPartSchema).describe("The matching text in pieces, matched words flagged"),
  })),
  next_offset: z.number().nullable().describe("Pass as offset for the next page; null when there is none"),
});
const chatSearchRoute = createRoute({
  method: "get",
  path: "/search/chats",
  tags: ["Conversations"],
  summary: "Search your own chats by title and message text",
  middleware: [requireAuth] as const,
  request: { query: ChatSearchQuerySchema },
  responses: {
    200: { content: { "application/json": { schema: ChatSearchResultSchema } }, description: "Matching chats and messages, newest first, at most 30 messages a page." },
    ...errorResponses({ 400: "Type at least two letters", 401: "Sign in first" }),
  },
});

conversationsRoutes.openapi(chatSearchRoute, (c) => {
  const actor = c.get("person");
  const { q, limit, offset, conversation_id: conversationId } = c.req.valid("query");
  if (q.trim().length < CHAT_SEARCH_MIN_CHARS) return c.json({ error: "Type at least two letters to search your chats." }, 400);
  return c.json(searchChats(actor, q, { limit, offset, ...(conversationId ? { conversationId } : {}) }), 200);
});

// Registered before the "/:id" family on purpose: Hono matches in
// registration order, and "by-workspace" would otherwise be read as an id.
const byWorkspaceRoute = createRoute({
  method: "get",
  path: "/by-workspace/{sessionId}",
  tags: ["Conversations"],
  summary: "Find my conversation holding a coding workspace",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("sessionId", "csess-example123") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ conversation_id: z.string() }) } }, description: "The conversation that holds this workspace." },
    ...errorResponses({ 401: "Sign in first", 404: "No conversation for this workspace" }),
  },
});
conversationsRoutes.openapi(byWorkspaceRoute, (c) => {
  const actor = c.get("person");
  const sessionId = c.req.valid("param").sessionId;
  const row = db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.codingSessionId, sessionId), eq(conversations.personId, actor.id), ne(conversations.status, "deleted")))
    .get();
  // Unknown session, someone else's session, soft-deleted or archived-away:
  // every miss is the same 404 so ids cannot be probed.
  // CODE-08 C20: the same work for every miss (the trash read and the gate always run), and a demoted owner is a miss like any other.
  const trashed = workspaceSessionsInTrash([sessionId]).size > 0;
  const readable = workspaceReadableBy(actor, actor.id);
  if (!row || trashed || !readable || isTemporaryConversation(row.id)) return c.json({ error: "No conversation for this workspace." }, 404);
  return c.json({ conversation_id: row.id }, 200);
});

conversationsRoutes.get("/:id", requireAuth, async (c) => {
  const actor = c.get("person");
  const result = getConversation(actor, c.req.param("id"));
  if (!result.ok) return refuseWith(c, result);
  // CHAT-TITLE-01: a stored chat read with no title and nothing on its way gets its title asked for again.
  if (result.value.mode === "temporary") return c.json(result.value);
  // CHAT-TITLE-02: a stored chat with no title gets its provisional one now; one still on a provisional (or none) is asked for a model title.
  const provisional = result.value.title == null ? ensureProvisionalTitle(result.value.id) : null;
  ensureConversationTitleScheduled(result.value.id);
  return c.json(provisional ? { ...result.value, title: provisional } : result.value);
});

/** CHAT-18: a `limit` query value as a whole number from 1 to `max`, or null. */
function pageLimit(raw: string, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= max ? n : null;
}

// CHAT-18: with `limit` (the chat asks for 50) the answer is `{ turns, next_cursor }`: the newest `limit` turns, oldest first, and
// `before=<next_cursor>` reads the page of older turns. Without `limit` it is the plain array it always was, capped at the newest
// 500 turns. `since` (a poll for what is new) keeps its own whole-tail read.
conversationsRoutes.get("/:id/export", requireAuth, async (c) => {
  const actor = c.get("person");
  const format = parseExportFormat(c.req.query("format"));
  if (!format) return c.json({ error: "Choose Markdown (md) or plain text (txt) for the export." }, 400);
  const result = exportConversation(actor, c.req.param("id"), format);
  if (!result.ok) return c.json({ error: result.error }, result.status);
  c.header("Content-Type", result.value.contentType);
  c.header("Content-Disposition", `attachment; filename="${result.value.filename}"`);
  c.header("Cache-Control", "no-store");
  return c.body(result.value.body);
});

/** UI-SPEED-02: the viewer's own rating rides on each turn (`my_feedback`: "up", "down" or null), read in one query for the page. Opening
 * a chat used to ask `/turns/{id}/feedback` once per turn (fifty requests) and held the messages until all had answered. */
function withMyFeedback<T extends { id: string }>(actor: PersonRow, turns: T[]): Array<T & { my_feedback: "up" | "down" | null }> {
  const mine = new Map<string, "up" | "down">();
  for (let start = 0; start < turns.length; start += 500) {
    const ids = turns.slice(start, start + 500).map((turn) => turn.id);
    for (const row of db.select({ turnId: replyFeedback.turnId, verdict: replyFeedback.verdict }).from(replyFeedback).where(and(eq(replyFeedback.personId, actor.id), inArray(replyFeedback.turnId, ids))).all()) {
      if (row.verdict === "up" || row.verdict === "down") mine.set(row.turnId, row.verdict);
    }
  }
  return turns.map((turn) => ({ ...turn, my_feedback: mine.get(turn.id) ?? null }));
}

conversationsRoutes.get("/:id/turns", requireAuth, async (c) => {
  const actor = c.get("person");
  const since = c.req.query("since");
  const limitParam = c.req.query("limit");
  const before = c.req.query("before") || null;
  const limit = limitParam === undefined ? undefined : pageLimit(limitParam, TURN_PAGE_MAX);
  if (limit === null) return c.json({ error: `The limit must be a whole number from 1 to ${TURN_PAGE_MAX}.` }, 400);
  try {
    const result = listConversationTurnsPage(actor, c.req.param("id"), { since, limit, before });
    if (!result.ok) return refuseWith(c, result);
    const turns = withMyFeedback(actor, result.value.turns);
    return limit === undefined ? c.json(turns) : c.json({ turns, next_cursor: result.value.nextCursor });
  } catch (error) {
    if (error instanceof PageCursorError) return c.json({ error: error.message }, 400);
    throw error;
  }
});

const workspaceRoute = createRoute({
  method: "put", path: "/{id}/workspace", tags: ["Conversations"], summary: "Attach a coding workspace to a conversation",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "conv-example123"), body: { required: true, content: { "application/json": { schema: z.object({ session_id: z.string().nullable() }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ coding_session_id: z.string().nullable() }) } }, description: "The conversation workspace attachment." }, ...errorResponses({ 400: "Temporary conversation or invalid request", 401: "Sign in first", 403: "Children and teens cannot attach workspaces", 404: "Conversation or owned coding session not found" }) },
});
conversationsRoutes.openapi(workspaceRoute, (c) => {
  const actor = c.get("person");
  if (audienceBand(actor) !== "adult") return c.json({ error: "Children and teens cannot attach a workspace. Ask an adult to use Code in a regular chat." }, 403);
  const { id } = c.req.valid("param");
  if (isTemporaryConversation(id)) return c.json({ error: "Workspaces are not available in temporary chats. Start a regular chat to attach one." }, 400);
  const conversation = db.select().from(conversations).where(eq(conversations.id, id)).get();
  if (!conversation || conversation.personId !== actor.id || conversation.status === "deleted") return c.json({ error: "Conversation not found." }, 404);
  const sessionId = c.req.valid("json").session_id;
  if (sessionId !== null) {
    const session = db.select({ id: codingSessions.id }).from(codingSessions).where(and(eq(codingSessions.id, sessionId), eq(codingSessions.personId, actor.id), isNull(codingSessions.deletedAt))).get();
    if (!session) return c.json({ error: "Coding session not found." }, 404);
  }
  // CODE-08 C6 (ACCT-TAINT-02): a chat with a workspace is untrusted for good (never cleared on detach), so it stays on Stack engines.
  db.update(conversations).set({ codingSessionId: sessionId, ...(sessionId !== null ? { untrusted: true } : {}), updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(conversations.id, id)).run();
  bumpTranscriptGeneration(); // the chat a session's copy is read through just changed (CODE-08 step 6c): drop every remembered compare verdict
  return c.json({ coding_session_id: sessionId }, 200);
});

const createWorkspaceRoute = createRoute({ method: "post", path: "/{id}/workspace/create", tags: ["Conversations"], summary: "Start a workspace in this conversation", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "conv-example123"), body: { required: true, content: { "application/json": { schema: z.object({ session: CreateCodingSessionInput, first_task: z.string().trim().min(1).max(200_000).optional() }).strict() } } } },
  responses: { 201: { content: { "application/json": { schema: z.object({ coding_session_id: z.string() }) } }, description: "The workspace created and attached to this conversation." }, ...errorResponses({ 400: "Invalid or temporary conversation", 401: "Sign in first", 403: "Coding is not available to this person", 404: "Conversation not found", 409: "Coding is not ready or this conversation already has a workspace" }) },
});
conversationsRoutes.openapi(createWorkspaceRoute, async (c) => {
  const actor = c.get("person");
  if (audienceBand(actor) !== "adult") return c.json({ error: "Children and teens cannot start a workspace." }, 403);
  if (actor.role !== "owner") return c.json({ error: "Only the owner can start a workspace from chat." }, 403);
  const { id } = c.req.valid("param");
  if (isTemporaryConversation(id)) return c.json({ error: "Workspaces are not available in temporary chats." }, 400);
  const conversation = db.select().from(conversations).where(eq(conversations.id, id)).get();
  if (!conversation || conversation.personId !== actor.id || conversation.status === "deleted") return c.json({ error: "Conversation not found." }, 404);
  if (conversation.codingSessionId) return c.json({ error: "This conversation already has a workspace." }, 409);
  const { session: sessionInput, first_task } = c.req.valid("json");
  // PREP-34: an outside agent does not run on this home's model, so the local coder's parts are not asked of it; createCodingSession still
  // checks the person, the admin's policy, the fence and the person's own sign-in.
  if (!sessionInput.worker || sessionInput.worker === "local") {
    const readiness = await codingReadiness({ fresh: true });
    if (!readiness.ready) return c.json({ error: readinessLineFor(readiness, isOwnerOrAdmin(actor)) }, 409);
  }
  try {
    const result = db.transaction(() => {
      const current = db.select().from(conversations).where(eq(conversations.id, id)).get();
      if (!current || current.personId !== actor.id || current.status === "deleted" || current.codingSessionId) throw new CodingSessionError("busy", "This conversation changed while starting the workspace. Try again.");
      const session = createCodingSession(actor, sessionInput);
      // PREP-40: a first message with attachments is sent after the session exists (the upload needs it), so it carries no first task here.
      if (first_task) queueFirstCodingMessage(actor.id, session.id, first_task);
      db.update(conversations).set({ codingSessionId: session.id, untrusted: true, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(conversations.id, id)).run();
      bumpTranscriptGeneration();
      return session.id;
    });
    if (first_task) startFirstCodingMessage(actor.id, result);
    return c.json({ coding_session_id: result }, 201);
  } catch (e) {
    if (e instanceof CodingSessionError) return c.json({ error: e.message }, e.code === "not_allowed" ? 403 : e.code === "not_found" ? 404 : e.code === "busy" ? 409 : 400);
    throw e;
  }
});

// CODE-STEP6: a workspace conversation's message queue. The rows stay in the one persistent queue (`coding_queued_messages`); these routes
// resolve the conversation's own workspace session and reuse the same queue code, so order, limits, restart safety and draining are shared.
const WQ_STATUS = { not_allowed: 403, not_found: 404, bad_input: 400, busy: 409 } as const;
const wqErrors = errorResponses({ 400: "A bad message", 401: "Sign in first", 403: "Not allowed", 404: "Not found", 409: "No workspace here, or the queue is full" });
const wqParams = z.object({ id: idParamSchema("id", "conv-example123").shape.id, message: z.string().regex(/^cqm-[a-z0-9]+$/) });
type WqResolved = { person: PersonRow; sessionId: string } | { error: string; status: 404 | 409 };
function workspaceSessionOf(actor: PersonRow, id: string): WqResolved {
  const conversation = db.select().from(conversations).where(eq(conversations.id, id)).get();
  if (!conversation || conversation.personId !== actor.id || conversation.status === "deleted" || isTemporaryConversation(id)) return { error: "Conversation not found.", status: 404 };
  if (conversation.codingSessionId && !workspaceReadableBy(actor, conversation.personId)) return { error: "Conversation not found.", status: 404 }; // CODE-08 C20: a demoted owner's workspace chat is gone
  if (!conversation.codingSessionId) return { error: "This conversation has no workspace. Start one first.", status: 409 };
  return { person: actor, sessionId: conversation.codingSessionId };
}
const wqFail = (e: unknown) => (e instanceof CodingSessionError ? { error: e.message, status: WQ_STATUS[e.code] } : null);
const wqListRoute = createRoute({ method: "get", path: "/{id}/workspace/queue", tags: ["Conversations"], summary: "The workspace messages waiting in this conversation", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "conv-example123") },
  responses: { 200: { content: { "application/json": { schema: z.object({ queued: z.array(z.object({ id: z.string(), text: z.string() })), waiting: z.object({ turn_id: z.string(), line: z.unknown() }).nullable() }) } }, description: "The queue, oldest first." }, ...wqErrors } });
conversationsRoutes.openapi(wqListRoute, (c) => {
  const actor = c.get("person"); const r = workspaceSessionOf(actor, c.req.valid("param").id);
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const turn = activeTurnOf(r.sessionId);
  return c.json({ queued: queuedMessages(actor, r.sessionId), waiting: turn ? { turn_id: turn, line: turnQueueLine(actor, turn) } : null }, 200);
});
const wqAddRoute = createRoute({ method: "post", path: "/{id}/workspace/queue", tags: ["Conversations"], summary: "Send a message to this conversation's workspace: it starts a turn, or waits in the queue", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "conv-example123"), body: { required: true, content: { "application/json": { schema: z.object({ text: z.string() }).strict() } } } },
  responses: { 202: { content: { "application/json": { schema: z.object({ turn_id: z.string().optional(), tier: z.string().optional(), queued_message_id: z.string().optional(), position: z.number().optional() }) } }, description: "A turn started, or the message waits." }, ...wqErrors } });
conversationsRoutes.openapi(wqAddRoute, (c) => {
  const actor = c.get("person"); const r = workspaceSessionOf(actor, c.req.valid("param").id);
  if ("error" in r) return c.json({ error: r.error }, r.status);
  try { return c.json(sendCodingMessage(actor, r.sessionId, c.req.valid("json").text), 202); } catch (e) { const f = wqFail(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const wqCancelRoute = createRoute({ method: "delete", path: "/{id}/workspace/queue/{message}", tags: ["Conversations"], summary: "Take back a waiting workspace message", middleware: [requireAuth] as const,
  request: { params: wqParams }, responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Taken back." }, ...wqErrors } });
conversationsRoutes.openapi(wqCancelRoute, (c) => {
  const actor = c.get("person"); const p = c.req.valid("param"); const r = workspaceSessionOf(actor, p.id);
  if ("error" in r) return c.json({ error: r.error }, r.status);
  return cancelQueuedMessage(actor, r.sessionId, p.message) ? c.json({ ok: true as const }, 200) : c.json({ error: "That message is not waiting any more." }, 404);
});
const wqNowRoute = createRoute({ method: "post", path: "/{id}/workspace/queue/{message}/now", tags: ["Conversations"], summary: "Send a waiting workspace message ahead of the others", middleware: [requireAuth] as const,
  request: { params: wqParams }, responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "The message leads the queue." }, ...wqErrors } });
conversationsRoutes.openapi(wqNowRoute, (c) => {
  const actor = c.get("person"); const p = c.req.valid("param"); const r = workspaceSessionOf(actor, p.id);
  if ("error" in r) return c.json({ error: r.error }, r.status);
  try { sendCodingNow(actor, r.sessionId, p.message); return c.json({ ok: true as const }, 200); } catch (e) { const f = wqFail(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

// PROJECTS-01a: converted to @hono/zod-openapi when touched; one field
// per request, each branch keeping its own checks and messages.
const PatchConversationBody = z.object({
  title: z.unknown().optional().describe("A new title, or null to let the model name it."),
  pinned: z.unknown().optional().describe("Keep it at the top of the list."),
  archived: z.unknown().optional().describe("Shelve or restore the chat (CONV-ARCHIVE-01)."),
  mode: z.unknown().optional().describe("chat, research or temporary."),
  settings: z.unknown().optional().describe("A key-wise settings patch; null removes a key."),
  companion_id: z.unknown().optional().describe("The companion that speaks in this chat, or null for your own pick (COMPANIONS-PICK-01)."),
  folder_id: z.unknown().optional().describe("Move the chat into a project (chat folder) id, or out with null (PROJECTS-01a)."),
  placement: z.unknown().optional().describe("Continue a side conversation in Chat."),
});

const patchConversationRoute = createRoute({
  method: "patch",
  path: "/{id}",
  tags: ["Conversations"],
  summary: "Change a conversation",
  middleware: [requireAuth, emptyJsonBodyAsObject] as const,
  request: { params: idParamSchema("id", "conv-example123"), body: { required: false, content: { "application/json": { schema: PatchConversationBody } } } },
  responses: {
    200: { content: { "application/json": { schema: Conversation } }, description: "The changed conversation." },
    ...errorResponses({ 400: "A bad value", 401: "Sign in first", 403: "Not allowed for this person", 404: "Conversation not found" }),
  },
});

conversationsRoutes.openapi(patchConversationRoute, (c) => {
  const actor = c.get("person");
  const body = (c.req.valid("json") ?? {}) as { title?: string | null; pinned?: boolean; archived?: boolean; mode?: Conversation["mode"]; settings?: unknown; folder_id?: unknown; companion_id?: unknown };
  const id = c.req.valid("param").id;
  if (Object.hasOwn(body, "companion_id")) {
    const picked = body.companion_id;
    if (picked !== null && typeof picked !== "string") return c.json(apiError("companion_choose"), 400);
    if (picked !== null && (resolvePersona(picked).id !== picked || !mayUseCompanion(actor, resolvePersona(picked)))) return c.json(apiError("companion_unavailable"), 403);
  }
  if (Object.hasOwn(body, "folder_id") && body.folder_id !== null && typeof body.folder_id !== "string") return c.json({ error: "folder_id must be a project id or null" }, 400);
  if (body.archived !== undefined && typeof body.archived !== "boolean") return c.json({ error: "archived must be a boolean" }, 400);
  const mode = body.mode === undefined ? undefined : Conversation.shape.mode.safeParse(body.mode);
  if (mode && (!mode.success || mode.data === undefined)) return c.json({ error: "invalid conversation mode" }, 400);
  if (Object.hasOwn(body, "settings") && (!body.settings || typeof body.settings !== "object" || Array.isArray(body.settings))) return c.json({ error: "settings must be an object" }, 400);
  if (body.title !== undefined && body.title !== null && typeof body.title !== "string") return c.json({ error: "title must be text or null" }, 400);
  if (body.pinned !== undefined && typeof body.pinned !== "boolean") return c.json({ error: "pinned must be a boolean" }, 400);
  if (!Object.keys(body).some((key) => ["placement", "companion_id", "folder_id", "archived", "mode", "settings", "title", "pinned"].includes(key))) return c.json({ error: "Send at least one conversation field to change." }, 400);
  let result: ConversationOpResult<Conversation> | undefined;
  const tx = sqlite.transaction(() => {
    const apply = (next: ConversationOpResult<Conversation>) => { if (!next.ok) throw next; result = next; };
    if (Object.hasOwn(body, "placement")) apply(updateConversationPlacement(actor, id, (body as any).placement));
    if (Object.hasOwn(body, "companion_id")) apply(updateConversationCompanion(actor, id, body.companion_id as string | null));
    if (Object.hasOwn(body, "folder_id")) apply(updateConversationFolder(actor, id, body.folder_id as string | null));
    if (body.archived !== undefined) apply(updateConversationArchived(actor, id, body.archived));
    if (mode?.success && mode.data !== undefined) apply(updateConversationMode(actor, id, mode.data));
    if (Object.hasOwn(body, "settings")) apply(updateConversationSettings(actor, id, body.settings));
    if (Object.hasOwn(body, "title") || Object.hasOwn(body, "pinned")) apply(updateConversationTitle(actor, id, body.title, body.pinned));
  });
  try { tx(); } catch (error) {
    if (error && typeof error === "object" && "ok" in error && (error as { ok?: unknown }).ok === false) {
      const refusal = error as Extract<ConversationOpResult<Conversation>, { ok: false }>;
      return refuseWith(c, refusal);
    }
    throw error;
  }
  if (!result?.ok) return c.json({ error: "Conversation could not be updated." }, 400);
  if (body.archived !== undefined || body.pinned !== undefined || Object.hasOwn(body, "title")) mirrorConversationToSession(id, { archived: body.archived, pinned: body.pinned, title: body.title });
  return c.json(withoutWorkspaceKey(result.value), 200);
});

conversationsRoutes.delete("/:id", requireAuth, async (c) => {
  const actor = c.get("person");
  const result = deleteConversationById(actor, c.req.param("id"), { media: c.req.query("media") === "1" });
  if (!result.ok) return refuseWith(c, result);
  return c.json({ ok: true });
});

conversationsRoutes.get("/:id/media-count", requireAuth, (c) => {
  const actor = c.get("person");
  const found = getConversation(actor, c.req.param("id"));
  if (!found.ok) return refuseWith(c, found);
  const files = chatMediaFiles(actor, c.req.param("id"));
  return c.json({ images: files.filter((f) => f.kind === "image").length, videos: files.filter((f) => f.kind === "video").length });
});


const resumeRoute = createRoute({
  method: "post",
  path: "/{id}/resume",
  tags: ["Conversations"],
  summary: "Continue my saved conversation",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "conv-example123") },
  responses: {
    200: { content: { "application/json": { schema: Conversation } }, description: "Active conversation, with history preserved." },
    ...errorResponses({ 401: "Sign in first", 404: "Conversation not found" }),
  },
});
conversationsRoutes.openapi(resumeRoute, (c) => {
  const result = resumeConversation(c.get("person"), c.req.valid("param").id);
  if (!result.ok) return c.json({ error: result.error }, 404);
  return c.json(withoutWorkspaceKey(result.value), 200);
});

// Row 28: what this chat (and its project folder) used on the engine. The signed-in person's own chats only, for every role.
const UsageTotalsShape = z.object({ turns: z.number(), calls: z.number(), input_tokens: z.number(), cache_read_tokens: z.number(), output_tokens: z.number(), total_tokens: z.number(), unmeasured_calls: z.number() });
const usageRoute = createRoute({ method: "get", path: "/{id}/usage", tags: ["Conversations"], summary: "Engine token counts for my chat and its project folder", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "conv-example123") },
  responses: { 200: { content: { "application/json": { schema: z.object({ chat: UsageTotalsShape, project: UsageTotalsShape.extend({ name: z.string(), chats: z.number() }).nullable() }) } }, description: "Counts from the engine." }, ...errorResponses({ 401: "Not signed in", 404: "Not one of your chats" }) } });
conversationsRoutes.openapi(usageRoute, (c) => {
  const usage = chatUsage(c.get("person").id, c.req.valid("param").id);
  return usage ? c.json(usage, 200) : c.json({ error: "That chat was not found. It may have been deleted." }, 404);
});
