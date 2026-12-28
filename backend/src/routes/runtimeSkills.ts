// HOME-10: runtime instruction skills (Settings > Skills > New skill). A person writes a name, a "when to use it" line and instructions;
// every save keeps a version (all kept), and Try a phrase runs a typed draft in a temporary chat (nothing stored, rate limited).
// The text is delivered to the chat by the existing writing_format path (lib/writingFormats.ts), never by a route here.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, refuseWith } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { gateTurnBudget } from "@/lib/turnGate";
import { triesLeft } from "@/lib/companionTryDraft";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import {
  INSTRUCTIONS_MAX, NAME_MAX, RUNTIME_SKILL_VERSIONS_KEPT, WHEN_MAX, createRuntimeSkill, deleteRuntimeSkill, getRuntimeSkill, isVisibleTo, listRuntimeSkillVersions,
  mayEditSkill, mayWriteSkills, restoreRuntimeSkillVersion, runtimeSkillInputSchema, saveRuntimeSkill, skillsAvailableTo, skillsVisibleTo, trySkillSchema, type RuntimeSkill,
} from "@/lib/runtimeSkills";
import type { PersonRow } from "@/types";

export const runtimeSkillsRoutes = apiRouter();

const SkillRow = z.object({
  id: z.string(), name: z.string(), when_to_use: z.string(), scope: z.enum(["personal", "household"]), child_allowed: z.boolean(), can_edit: z.boolean(),
  updated_at: z.string(), updated_by: z.string(), correction: z.string().nullable(),
});
const SkillDetail = SkillRow.extend({ instructions: z.string() });
const rowOf = (actor: PersonRow, skill: RuntimeSkill) => ({ id: skill.id, name: skill.name, when_to_use: skill.when_to_use, scope: skill.scope, child_allowed: skill.child_allowed, can_edit: mayEditSkill(actor, skill), updated_at: skill.updated_at, updated_by: skill.updated_by, correction: skill.correction });
const detailOf = (actor: PersonRow, skill: RuntimeSkill) => ({ ...rowOf(actor, skill), instructions: skill.instructions });
const idParams = z.object({ id: z.string().min(1).max(40).openapi({ param: { name: "id", in: "path" } }) });
const versionParams = idParams.extend({ versionId: z.string().min(1).max(40).openapi({ param: { name: "versionId", in: "path" } }) });
const edit = runtimeSkillInputSchema.omit({ scope: true });
const jsonBody = <S extends z.ZodTypeAny>(schema: S) => ({ content: { "application/json": { schema } }, required: true as const });
const reply = <S extends z.ZodTypeAny>(schema: S, description: string) => ({ content: { "application/json": { schema } }, description });
const errors = errorResponses({ 400: "That could not be saved", 401: "Not signed in", 403: "Not allowed", 404: "No such skill", 429: "Too many practice phrases" });
const adultOnly = (actor: PersonRow) => mayWriteSkills(actor) ? null : { status: 403 as const, error: "Skills you write are for adults. Ask an adult to add one for you." };

runtimeSkillsRoutes.openapi(createRoute({ method: "get", path: "/", tags: ["Skills"], summary: "List the skills you can see and change", middleware: [requireAuth] as const,
  responses: { 200: reply(z.object({ skills: z.array(SkillRow), limits: z.object({ name_max: z.number(), when_max: z.number(), instructions_max: z.number() }) }), "Household skills and your own, by name."), ...errors } }), (c) => {
  const actor = c.get("person"), denied = adultOnly(actor); if (denied) return refuseWith(c, denied);
  return c.json({ skills: skillsVisibleTo(actor).map((skill) => rowOf(actor, skill)), limits: { name_max: NAME_MAX, when_max: WHEN_MAX, instructions_max: INSTRUCTIONS_MAX } }, 200);
});

// The composer's pick list: what this person's chat may use (the same read as the tool), names only, so a child or teen sees their allowed ones.
runtimeSkillsRoutes.openapi(createRoute({ method: "get", path: "/usable", tags: ["Skills"], summary: "List the skills you can pick in chat", middleware: [requireAuth] as const,
  responses: { 200: reply(z.object({ skills: z.array(z.object({ id: z.string(), name: z.string(), when_to_use: z.string() })) }), "Skills your chat may use, by name."), ...errors } }), (c) =>
  c.json({ skills: skillsAvailableTo(c.get("person")).map(({ id, name, when_to_use }) => ({ id, name, when_to_use })) }, 200));

runtimeSkillsRoutes.openapi(createRoute({ method: "post", path: "/", tags: ["Skills"], summary: "Write a new skill", middleware: [requireAuth] as const, request: { body: jsonBody(runtimeSkillInputSchema) },
  responses: { 200: reply(SkillDetail, "The saved skill."), ...errors } }), (c) => {
  const actor = c.get("person"), result = createRuntimeSkill(actor, c.req.valid("json"));
  return result.ok ? c.json(detailOf(actor, result.value), 200) : refuseWith(c, result);
});

runtimeSkillsRoutes.openapi(createRoute({ method: "post", path: "/try", tags: ["Skills"], summary: "Try a phrase on a skill as it is on screen", middleware: [requireAuth] as const,
  request: { body: jsonBody(trySkillSchema.extend({ message: z.string().trim().min(1, "Type a phrase to try.").max(500, "A phrase to try can be at most 500 characters."), conversation_id: z.string().max(80).optional() })) },
  responses: { 200: reply(z.object({ name: z.string(), reply: z.object({ text: z.string() }), conversation_id: z.string(), used_skill: z.boolean(), remaining: z.number() }), "The reply, and whether the model used the skill. Nothing is stored."), ...errors } }), async (c) => {
  const actor = c.get("person"), denied = adultOnly(actor); if (denied) return refuseWith(c, denied);
  if (!gateTurnBudget(actor).ok) return refuseWith(c, { status: 429, error: "That is a lot of messages at once. Wait a few seconds and send it again.", code: "turn_rate_limited" });
  const { message, conversation_id, ...draft } = c.req.valid("json");
  const next = await runTurnNext(actor, "chat", message, { temporary: true, trySkill: draft, ...(conversation_id ? { conversationId: conversation_id } : {}) });
  if (!next.ok) return refuseWith(c, { status: next.status, error: next.error, code: next.code });
  const used = (next.toolEvents ?? []).some((event) => event.t === "tool_result" && event.package_id === "writing_format");
  return c.json({ name: draft.name, reply: { text: next.value.reply.text }, conversation_id: next.value.conversation_id, used_skill: used, remaining: triesLeft(actor.id, "skill-try") }, 200);
});

runtimeSkillsRoutes.openapi(createRoute({ method: "get", path: "/{id}", tags: ["Skills"], summary: "Read one skill", middleware: [requireAuth] as const, request: { params: idParams },
  responses: { 200: reply(SkillDetail, "The skill with its instructions."), ...errors } }), (c) => {
  const actor = c.get("person"), denied = adultOnly(actor); if (denied) return refuseWith(c, denied);
  const skill = getRuntimeSkill(c.req.valid("param").id);
  return skill && isVisibleTo(actor, skill) ? c.json(detailOf(actor, skill), 200) : refuseWith(c, { status: 404, error: "That skill is not here anymore. Reload the list and pick another." });
});

runtimeSkillsRoutes.openapi(createRoute({ method: "put", path: "/{id}", tags: ["Skills"], summary: "Save a skill (keeps the one before it)", middleware: [requireAuth] as const, request: { params: idParams, body: jsonBody(edit) },
  responses: { 200: reply(SkillDetail, "The saved skill."), ...errors } }), (c) => {
  const actor = c.get("person"), result = saveRuntimeSkill(actor, c.req.valid("param").id, c.req.valid("json"));
  return result.ok ? c.json(detailOf(actor, result.value), 200) : refuseWith(c, result);
});

runtimeSkillsRoutes.openapi(createRoute({ method: "delete", path: "/{id}", tags: ["Skills"], summary: "Delete a skill and its history", middleware: [requireAuth] as const, request: { params: idParams },
  responses: { 200: reply(z.object({ id: z.string() }), "Deleted."), ...errors } }), (c) => {
  const result = deleteRuntimeSkill(c.get("person"), c.req.valid("param").id);
  return result.ok ? c.json(result.value, 200) : refuseWith(c, result);
});

const versionRow = z.object({ id: z.string(), saved_at: z.string().nullable(), by_name: z.string().nullable(), name: z.string() });
runtimeSkillsRoutes.openapi(createRoute({ method: "get", path: "/{id}/versions", tags: ["Skills"], summary: "List a skill's earlier versions", middleware: [requireAuth] as const, request: { params: idParams },
  responses: { 200: reply(z.object({ versions: z.array(versionRow), kept: z.number() }), `Earlier versions, newest first (all are kept).`), ...errors } }), (c) => {
  const actor = c.get("person"), denied = adultOnly(actor); if (denied) return refuseWith(c, denied);
  const { id } = c.req.valid("param"), skill = getRuntimeSkill(id);
  if (!skill || !isVisibleTo(actor, skill)) return refuseWith(c, { status: 404, error: "That skill is not here anymore. Reload the list and pick another." });
  return c.json({ versions: listRuntimeSkillVersions(id).map((v) => ({ id: v.id, saved_at: v.saved_at, by_name: v.by_name, name: v.fields.name })), kept: RUNTIME_SKILL_VERSIONS_KEPT }, 200);
});

runtimeSkillsRoutes.openapi(createRoute({ method: "get", path: "/{id}/versions/{versionId}", tags: ["Skills"], summary: "Read one earlier version", middleware: [requireAuth] as const, request: { params: versionParams },
  responses: { 200: reply(versionRow.extend({ fields: z.object({ name: z.string(), when_to_use: z.string(), instructions: z.string(), child_allowed: z.boolean() }) }), "The text of that version, to look at."), ...errors } }), (c) => {
  const actor = c.get("person"), denied = adultOnly(actor); if (denied) return refuseWith(c, denied);
  const { id, versionId } = c.req.valid("param"), skill = getRuntimeSkill(id);
  if (!skill || !isVisibleTo(actor, skill)) return refuseWith(c, { status: 404, error: "That skill is not here anymore. Reload the list and pick another." });
  const version = listRuntimeSkillVersions(id).find((item) => item.id === versionId);
  return version ? c.json({ id: version.id, saved_at: version.saved_at, by_name: version.by_name, name: version.fields.name, fields: version.fields }, 200) : refuseWith(c, { status: 404, error: "That earlier version is not here anymore. Open the history again and pick another." });
});

runtimeSkillsRoutes.openapi(createRoute({ method: "post", path: "/{id}/versions/{versionId}/restore", tags: ["Skills"], summary: "Restore an earlier version as a new save", middleware: [requireAuth] as const, request: { params: versionParams },
  responses: { 200: reply(SkillDetail, "Saved the old text as the current one; the one it replaced is kept in the history."), ...errors } }), (c) => {
  const actor = c.get("person"), { id, versionId } = c.req.valid("param"), result = restoreRuntimeSkillVersion(actor, id, versionId);
  return result.ok ? c.json(detailOf(actor, result.value), 200) : refuseWith(c, result);
});
