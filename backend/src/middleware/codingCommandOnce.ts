// CODE-08: a Code command may carry `X-Command-Id`. The first request with an id runs; a resend of it gets the stored answer and runs nothing.
// The id is claimed before the command runs. If the hub stops mid-command the claim stays unanswered, so a resend is refused rather than run again.
// A command that failed with a server error frees its id. Ids are per person and kept for a week.
import { createHash } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { db } from "@/db";
import { codingCommands } from "@/db/schema";
import { codingSessionRefusal } from "@/lib/codingSessions";
import { requireAuth } from "@/middleware/auth";
import type { AppEnv } from "@/types";

export const COMMAND_ID_HEADER = "x-command-id";
const KEEP_MS = 7 * 24 * 60 * 60_000;
const VALID_ID = /^[A-Za-z0-9_-]{8,100}$/;

export const codingCommandOnce = createMiddleware<AppEnv>(async (c, next) => {
  const id = c.req.header(COMMAND_ID_HEADER);
  if (!id || c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
  return requireAuth(c, async () => {
    if (!VALID_ID.test(id)) { c.res = c.json({ error: "That command id is not usable. Reload the page and try again." }, 400); return; }
    const personId = c.get("person").id;
    // A file upload is not read here: a resend of the same form has a new boundary, so only its method and address are compared.
    const body = c.req.header("content-type")?.startsWith("multipart/") ? "" : await c.req.text();
    const url = new URL(c.req.url);
    const fingerprint = createHash("sha256").update(`${c.req.method}\n${url.pathname}${url.search}\n${body}`).digest("hex");
    const mine = and(eq(codingCommands.personId, personId), eq(codingCommands.id, id));
    db.delete(codingCommands).where(and(eq(codingCommands.personId, personId), lt(codingCommands.createdAt, new Date(Date.now() - KEEP_MS).toISOString()))).run();
    const claimed = db.insert(codingCommands).values({ personId, id, fingerprint, createdAt: new Date().toISOString() }).onConflictDoNothing().returning().all().length === 1;
    if (!claimed) {
      // A stored answer is the command's own data: a person who may no longer use Code does not get it back.
      const refusal = codingSessionRefusal(c.get("person"));
      if (refusal) { c.res = c.json({ error: refusal }, 403); return; }
      const held = db.select().from(codingCommands).where(mine).get();
      if (held && held.fingerprint !== fingerprint) c.res = c.json({ error: "That command id was already used for something else. Reload the page and try again." }, 422);
      else if (!held || held.status === null) c.res = c.json({ error: "Home already has this command and has not answered it yet. Look at the session before sending it again." }, 409, { "x-command-pending": "1" });
      else c.res = new Response(held.body, { status: held.status, headers: { "content-type": "application/json" } });
      return;
    }
    try {
      await next();
    } catch (error) {
      db.delete(codingCommands).where(mine).run();
      throw error;
    }
    if (c.res.status >= 500) db.delete(codingCommands).where(mine).run();
    else db.update(codingCommands).set({ status: c.res.status, body: await c.res.clone().text() }).where(mine).run();
  });
});
