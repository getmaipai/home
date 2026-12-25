import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversations, sessions } from "@/db/schema";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { conversationsRoutes } from "@/routes/conversations";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import { createCodingSession } from "@/lib/codingSessions";
import { startRig, input, owner } from "./codingRig";

const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes); app.route("/api/code/sessions", codingSessionsRoutes);
const now = "2026-12-22T12:00:00.000Z";

function setup() {
  startRig();
  const who = owner();
  const session = createCodingSession(who, input() as never);
  const token = "token-owner"; db.insert(sessions).values({ id: "auth-1", personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now } as never).run();
  ensureWorkspaceConversation(who, session.id);
  const chat = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get();
  return { cookie: `session=${token}`, chatId: (chat as { id: string }).id, sessionId: session.id };
}
const send = (cookie: string, method: string, path: string, body: unknown) => app.request(`http://localhost${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("renaming a coding workspace from the chat page", () => {
  test("the session title route renames the session and its chat together; the conversations route does not know a session id", async () => {
    const { cookie, chatId, sessionId } = setup();
    expect((await send(cookie, "PATCH", `/api/conversations/${sessionId}`, { title: "New title" })).status).toBe(404);
    const res = await send(cookie, "PUT", `/api/code/sessions/${sessionId}/title`, { title: "New title" });
    expect(res.status).toBe(200);
    expect(db.select().from(conversations).where(eq(conversations.id, chatId)).get()?.title).toBe("New title");
    expect(db.select().from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.title).toBe("New title");
  });
});
