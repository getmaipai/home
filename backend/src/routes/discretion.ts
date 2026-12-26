// Discretion: the signed-in owner's own held-item log and its controls, the admin's counts, and topic proposals.
// Companion-owned (docs/design/companion/discretion-design.md). Nobody reads another person's items: an admin gets counts and delete.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords } from "@/db/schema";
import { requireAuth } from "@/middleware/auth";
import { apiRouter } from "@/lib/openapi";
import { isOwnerOrAdmin } from "@/lib/access";
import { countsPerPerson, ownLogHeldItems, readOwnLog } from "@/lib/discretion/log";
import { ownerFineToMention, ownerForget, ownerKeep } from "@/lib/discretion/fade";
import { approveTopic, personalTopics, activeHouseholdTopics, proposeTopic, rejectTopic } from "@/lib/discretion/topicProposals";
import type { AppEnv } from "@/types";
import type { Context } from "hono";

export const discretionRoutes = apiRouter();

/** Signed in means a person's own session. A paired device (a TV, a speaker, any bot) is never the person signing in. */
function viewerOf(c: Context<AppEnv>): { personId: string; signedIn: boolean } {
  const device = c.get("deviceId");
  const apiKey = c.get("apiKey");
  return { personId: c.get("person").id, signedIn: !device && !apiKey };
}
const bandOf = (role: string): "adult" | "teen" | "child" => (role === "child" ? "child" : role === "teen" ? "teen" : "adult");

discretionRoutes.get("/log", requireAuth, (c) => {
  const viewer = viewerOf(c);
  return c.json({ entries: readOwnLog(viewer, viewer.personId), items: ownLogHeldItems(viewer, viewer.personId) });
});

discretionRoutes.post("/items/:id/keep", requireAuth, (c) => (ownerKeep(viewerOf(c), c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "Sign in as the person this belongs to to keep it." }, 403)));
discretionRoutes.post("/items/:id/forget", requireAuth, (c) => (ownerForget(viewerOf(c), c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "Sign in as the person this belongs to to forget it." }, 403)));
discretionRoutes.post("/items/:id/fine-to-mention", requireAuth, (c) => (ownerFineToMention(viewerOf(c), c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "Only the person it belongs to, signed in, can allow this, and only for items the judge marked." }, 403)));

// Tightening is always safe, for any authenticated person, about their own item. Loosening never goes through here.
discretionRoutes.post("/items/:id/private", requireAuth, (c) => {
  const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, c.req.param("id"))).get();
  const me = c.get("person").id;
  if (!row || (row.person !== me && row.discretionOwner !== me)) return c.json({ error: "That is not one of your items." }, 403);
  db.update(memoryRecords).set({ discretion: true, discretionOwner: me, labelSource: "person" }).where(eq(memoryRecords.id, row.id)).run();
  return c.json({ ok: true });
});

// An admin sees counts and can delete. Nothing else about anyone's items.
discretionRoutes.get("/counts", requireAuth, (c) => (isOwnerOrAdmin(c.get("person")) ? c.json({ counts: countsPerPerson() }) : c.json({ error: "Only an admin can see counts." }, 403)));
discretionRoutes.delete("/items/:id", requireAuth, (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: "Only an admin can delete another person's item." }, 403);
  db.delete(memoryRecords).where(eq(memoryRecords.id, c.req.param("id"))).run();
  return c.json({ ok: true });
});

discretionRoutes.get("/topics", requireAuth, (c) => c.json({ household: activeHouseholdTopics(), personal: personalTopics(c.get("person").id) }));
discretionRoutes.post("/topics/propose", requireAuth, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: string; description?: string; examples?: string[]; scope?: "person" | "household" };
  if (!body.name || !body.description) return c.json({ error: "Give the topic a name and a description." }, 400);
  const p = c.get("person");
  const id = proposeTopic({ personId: p.id, role: bandOf(p.role), admin: isOwnerOrAdmin(p) }, { name: body.name, description: body.description, examples: body.examples ?? [], scope: body.scope === "household" ? "household" : "person" });
  return c.json({ id }, 201);
});
discretionRoutes.post("/topics/:id/approve", requireAuth, (c) => (approveTopic({ personId: c.get("person").id, admin: isOwnerOrAdmin(c.get("person")) }, c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "Only an admin can approve a household topic." }, 403)));
discretionRoutes.post("/topics/:id/reject", requireAuth, (c) => (rejectTopic({ personId: c.get("person").id, admin: isOwnerOrAdmin(c.get("person")) }, c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "Only an admin can reject a household topic." }, 403)));
