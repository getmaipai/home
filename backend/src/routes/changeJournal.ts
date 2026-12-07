// ACTION-UNDO-03 part C: Settings API over the change journal. Every signed-in person sees only their own rows,
// and can undo one entry or a whole batch. The listing never carries the restore recipe or the snapshot text.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { listJournal, undoJournalBatch, undoJournalEntry } from "@/lib/accounts/changeJournal";
import { journalRunnersFor } from "@/lib/accounts/journalRunners";

export const changeJournalRoutes = apiRouter();

/** What the UI shows for one journal row: the one-line what, plus whether it can still be undone. */
const JournalEntrySchema = z.object({
  id: z.string(),
  batchId: z.string().nullable(),
  tool: z.string(),
  at: z.string(),
  what: z.string(),
  status: z.enum(["pending", "applied"]),
  usedAt: z.string().nullable(),
  expiresAt: z.string(),
  undoable: z.boolean(),
  cannotBeUndone: z.boolean(),
});

/** A runner that threw means the world changed under the undo; the person gets this sentence, never server text. */
const UNDO_FAILED_MESSAGE = "That change could not be undone. It may have changed since.";

const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Change journal"],
  summary: "This person's recent journalled changes, newest first",
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ entries: z.array(JournalEntrySchema) }) } },
      description: "The newest 100 entries. No restore recipe, no snapshot text.",
    },
    ...errorResponses({ 401: "Not signed in" }),
  },
});

const undoRoute = createRoute({
  method: "post",
  path: "/{id}/undo",
  tags: ["Change journal"],
  summary: "Undo one journalled change",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "journal-entry-id") },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } },
      description: "Undone",
    },
    ...errorResponses({
      401: "Not signed in",
      404: "No such journal entry",
      409: "Already used, expired, or the state changed since",
    }),
  },
});

const batchUndoRoute = createRoute({
  method: "post",
  path: "/batch/{batchId}/undo",
  tags: ["Change journal"],
  summary: "Undo every entry of one journalled batch, newest first",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("batchId", "journal-batch-id") },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ ok: z.literal(true), undone: z.number() }) } },
      description: "Undone; the count says how many entries went back.",
    },
    ...errorResponses({
      401: "Not signed in",
      404: "No such batch for this person",
      409: "An entry inside the batch refused the undo",
    }),
  },
});

changeJournalRoutes.openapi(listRoute, (c) => {
  const person = c.get("person");
  return c.json({ entries: listJournal(person.id, { limit: 100 }) }, 200);
});

changeJournalRoutes.openapi(undoRoute, async (c) => {
  const person = c.get("person");
  let result: Awaited<ReturnType<typeof undoJournalEntry>>;
  try {
    result = await undoJournalEntry({ personId: person.id, entryId: c.req.valid("param").id, runners: journalRunnersFor(person) });
  } catch {
    return c.json({ error: UNDO_FAILED_MESSAGE }, 409);
  }
  if (result.ok) return c.json({ ok: true as const }, 200);
  if (result.status === 404) return c.json({ error: result.error }, 404);
  return c.json({ error: result.error }, 409);
});

changeJournalRoutes.openapi(batchUndoRoute, async (c) => {
  const person = c.get("person");
  let result: Awaited<ReturnType<typeof undoJournalBatch>>;
  try {
    result = await undoJournalBatch({ personId: person.id, batchId: c.req.valid("param").batchId, runners: journalRunnersFor(person) });
  } catch {
    return c.json({ error: UNDO_FAILED_MESSAGE }, 409);
  }
  if (result.ok) return c.json({ ok: true as const, undone: result.undone }, 200);
  if (result.status === 404) return c.json({ error: result.error }, 404);
  return c.json({ error: result.error }, 409);
});
