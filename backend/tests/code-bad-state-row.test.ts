// A coding session row whose state is not in the enum (an old or hand-edited row) must not take the lists down:
// GET /api/code/sessions and GET /api/activity answer 200, the good rows stay, the bad row is shown as a quiet "archived" row.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, sessions } from "@/db/schema";
import { activityRoutes } from "@/routes/activity";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import { createCodingSession } from "@/lib/codingSessions";
import { startRig, input, owner } from "./codingRig";

const app = new OpenAPIHono(); app.route("/api/activity", activityRoutes); app.route("/api/code/sessions", codingSessionsRoutes);

describe("a coding session row with a state outside the enum", () => {
  test("the sessions list and the activity list still answer 200 and keep the good rows", async () => {
    startRig();
    const who = owner();
    const good = createCodingSession(who, input() as never);
    const bad = createCodingSession(who, input({ title: "Old preview" }) as never);
    db.update(codingSessions).set({ state: "running" as never }).where(eq(codingSessions.id, bad.id)).run();
    const token = "token-owner";
    db.insert(sessions).values({ id: "auth-1", personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: "2026-12-22T12:00:00.000Z" } as never).run();
    const get = (path: string) => app.request(`http://localhost${path}`, { headers: { cookie: `session=${token}` } });
    const list = await get("/api/code/sessions");
    expect(list.status).toBe(200);
    const body = (await list.json()) as { id: string; state: string }[] | { sessions: { id: string; state: string }[] };
    const rows = Array.isArray(body) ? body : body.sessions;
    expect(rows.find((r) => r.id === good.id)).toBeDefined();
    expect(rows.find((r) => r.id === bad.id)?.state).toBe("archived");
    expect((await get("/api/activity")).status).toBe(200);
  });
});
