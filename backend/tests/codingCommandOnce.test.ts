// CODE-08: a Code command carries an id (X-Command-Id), and a resend of the same command never runs it twice.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db, sqlite } from "@/db";
import { sessions } from "@/db/schema";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { codingCommandOnce } from "@/middleware/codingCommandOnce";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import { input, owner, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

const app = new OpenAPIHono(); app.use("/api/code/*", codingCommandOnce); app.route("/api/code/sessions", codingSessionsRoutes);
let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => { rig.restore(); });

function cookieFor(actor: PersonRow): string {
  const token = `token-${actor.id}-${Math.random()}`;
  db.insert(sessions).values({ id: `auth-${token}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
  return `session=${token}`;
}
function seed() {
  const actor = owner(); const session = createCodingSession(actor, input()); updateSession(session.id, { state: "working" });
  return { actor, session, cookie: cookieFor(actor) };
}
const send = (cookie: string, id: string, body: object, commandId?: string) => app.request(`http://localhost/api/code/sessions/${id}/messages`, {
  method: "POST", headers: { cookie, "content-type": "application/json", ...(commandId ? { "x-command-id": commandId } : {}) }, body: JSON.stringify(body) });
const stored = () => (sqlite.query("SELECT (SELECT COUNT(*) FROM coding_queued_messages) + (SELECT COUNT(*) FROM coding_messages WHERE role = 'user') AS n").get() as { n: number }).n;

describe("a Code command id", () => {
  test("a resend answers the same and runs nothing again", async () => {
    const { session, cookie } = seed();
    const first = await send(cookie, session.id, { text: "go" }, "cmd-00000001");
    const after = stored();
    const again = await send(cookie, session.id, { text: "go" }, "cmd-00000001");
    expect([again.status, await again.json()]).toEqual([first.status, await first.json()]);
    expect(first.status).toBe(202);
    expect(stored()).toBe(after);
  });

  test("the same id on a different command is refused", async () => {
    const { session, cookie } = seed();
    await send(cookie, session.id, { text: "go" }, "cmd-00000002");
    const before = stored();
    const other = await send(cookie, session.id, { text: "something else" }, "cmd-00000002");
    expect(other.status).toBe(422);
    expect(stored()).toBe(before);
  });

  test("ids are per person, and a command without one behaves as before", async () => {
    const a = seed(); const b = seed();
    expect((await send(a.cookie, a.session.id, { text: "go" }, "cmd-00000003")).status).toBe(202);
    expect((await send(b.cookie, b.session.id, { text: "go" }, "cmd-00000003")).status).toBe(202);
    const before = stored();
    await send(a.cookie, a.session.id, { text: "twice" }); await send(a.cookie, a.session.id, { text: "twice" });
    expect(stored()).toBe(before + 2);
  });

  test("a resend while the first is still running is refused, not run", async () => {
    const { session, cookie } = seed();
    const [x, y] = await Promise.all([send(cookie, session.id, { text: "race" }, "cmd-00000004"), send(cookie, session.id, { text: "race" }, "cmd-00000004")]);
    expect([x.status, y.status].filter((s) => s === 202).length).toBeGreaterThanOrEqual(1);
    expect(stored()).toBe(1);
  });
});
