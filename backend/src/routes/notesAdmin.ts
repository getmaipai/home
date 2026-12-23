// HOME-08: an owner or admin marks a notes folder read-only (the household vault or one person's vault). The marker file lives in the vault
// (lib/notes/vault.ts setVaultReadOnly); every notes write path already refuses a marked vault. This route lists vaults (counts, never note
// content) and flips the marker, with one audit row per change (action and who, never the person whose folder it was).
import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { notes, people } from "@/db/schema";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { recordToolAudit } from "@/lib/toolAudit";
import { NOTES_TOOL_ID } from "@/lib/notes/tools";
import { isVaultReadOnly, setVaultReadOnly, type VaultRef } from "@/lib/notes/vault";

export const notesAdminRoutes = apiRouter();

const WHO = "Only the owner or an admin can change which notes folders are read-only.";
const allowed = (person: { role: string }) => person.role === "owner" || person.role === "admin";
const safeRead = (vault: VaultRef): boolean => { try { return isVaultReadOnly(undefined, vault); } catch { return false; } };

const VaultRow = z.object({
  scope: z.enum(["household", "person"]).describe("Whose folder this is"),
  ownerPersonId: z.string().nullable().describe("The person who owns the folder, null for the household folder"),
  ownerDisplayName: z.string().nullable().describe("That person's name, null for the household folder"),
  noteCount: z.number().int().describe("How many notes the folder holds"),
  readOnly: z.boolean().describe("True when nobody can save or import notes into the folder"),
});

const listRoute = createRoute({
  method: "get", path: "/vaults", tags: ["Notes"], summary: "List notes folders with their read-only state",
  description: "The household folder and one folder per person: name, how many notes, and whether it is read-only. Owner or admin only. Never returns note content.",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ vaults: z.array(VaultRow) }) } }, description: "The folders." }, ...errorResponses({ 401: "Sign in first", 403: WHO }) },
});
notesAdminRoutes.openapi(listRoute, (c) => {
  if (!allowed(c.get("person"))) return c.json({ error: WHO }, 403);
  const counts = new Map<string, number>();
  for (const row of db.select({ scope: notes.vaultScope, owner: notes.ownerPersonId, n: sql<number>`count(*)` }).from(notes).groupBy(notes.vaultScope, notes.ownerPersonId).all()) counts.set(`${row.scope}:${row.owner ?? ""}`, row.n);
  const household: z.infer<typeof VaultRow> = { scope: "household", ownerPersonId: null, ownerDisplayName: null, noteCount: counts.get("household:") ?? 0, readOnly: safeRead({ scope: "household" }) };
  const rows = db.select({ id: people.id, name: people.displayName }).from(people).where(isNull(people.deletedAt)).all();
  const persons = rows.map((p) => ({ scope: "person" as const, ownerPersonId: p.id, ownerDisplayName: p.name, noteCount: counts.get(`person:${p.id}`) ?? 0, readOnly: safeRead({ scope: "person", ownerPersonId: p.id }) }));
  return c.json({ vaults: [household, ...persons] }, 200);
});

const bodySchema = z.object({ readOnly: z.boolean().describe("True to make the folder read-only, false to allow saving again") });
const answer = z.object({ scope: z.enum(["household", "person"]), ownerPersonId: z.string().nullable(), readOnly: z.boolean() });

function toggle(person: { id: string; role: string }, vault: VaultRef, readOnly: boolean): { status: 200; body: z.infer<typeof answer> } | { status: 409; error: string } {
  try { setVaultReadOnly(undefined, vault, readOnly); }
  catch (error) {
    const message = error instanceof Error ? error.message : "";
    return { status: 409, error: /symbolic link/.test(message) ? message : "The folder could not be changed. Check that Home can write to its notes folder, then try again." };
  }
  recordToolAudit({ personId: person.id, tool: NOTES_TOOL_ID, action: readOnly ? "read_only_on" : "read_only_off", decision: "do", band: person.role });
  return { status: 200, body: { scope: vault.scope, ownerPersonId: vault.ownerPersonId ?? null, readOnly } };
}
const responses = { 200: { content: { "application/json": { schema: answer } }, description: "The folder's new state." }, ...errorResponses({ 401: "Sign in first", 403: WHO, 404: "No such person", 409: "The folder could not be changed" }) };

const householdRoute = createRoute({
  method: "put", path: "/vaults/household/read-only", tags: ["Notes"], summary: "Make the household notes folder read-only or writable",
  middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: bodySchema } } } }, responses,
});
notesAdminRoutes.openapi(householdRoute, (c) => {
  const person = c.get("person");
  if (!allowed(person)) return c.json({ error: WHO }, 403);
  const result = toggle(person, { scope: "household" }, c.req.valid("json").readOnly);
  return result.status === 200 ? c.json(result.body, 200) : c.json({ error: result.error }, 409);
});

const personRoute = createRoute({
  method: "put", path: "/vaults/person/{personId}/read-only", tags: ["Notes"], summary: "Make one person's notes folder read-only or writable",
  description: "The person id must belong to a real person; it is checked against the people list before any folder is touched.",
  middleware: [requireAuth] as const,
  request: { params: z.object({ personId: z.string().min(1).max(100).describe("The person whose folder changes") }), body: { content: { "application/json": { schema: bodySchema } } } }, responses,
});
notesAdminRoutes.openapi(personRoute, (c) => {
  const person = c.get("person");
  if (!allowed(person)) return c.json({ error: WHO }, 403);
  const { personId } = c.req.valid("param");
  const target = db.select({ id: people.id }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get();
  if (!target) return c.json({ error: "No person with that id lives in this home. Reload the page and try again." }, 404);
  const result = toggle(person, { scope: "person", ownerPersonId: target.id }, c.req.valid("json").readOnly);
  return result.status === 200 ? c.json(result.body, 200) : c.json({ error: result.error }, 409);
});
