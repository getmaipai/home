// CODE-08: every transcript change is journaled in the same transaction as the write, before any client can be sent it,
// so a reconnect that names its journal cursor gets the changes to messages it already holds instead of losing them.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db, sqlite } from "@/db";
import { sessions } from "@/db/schema";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import { input, owner, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

const app = new OpenAPIHono(); app.route("/api/code/sessions", codingSessionsRoutes);
let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => { rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
function cookieFor(actor: PersonRow): string {
  const token = `token-${actor.id}-${Math.random()}`;
  db.insert(sessions).values({ id: `auth-${token}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
  return `session=${token}`;
}
const journal = () => sqlite.query("SELECT rev, message_id AS id FROM coding_change_journal ORDER BY rev").all() as { rev: number; id: string }[];
function seed() {
  const actor = owner(); const session = createCodingSession(actor, input()); updateSession(session.id, { state: "working" });
  const first = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Wor")] });
  const second = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("next")] });
  return { actor, session, first, second };
}
type Line = { type: string; seq?: number; rev?: number; data?: { id: string; parts: { text?: string }[] } };
/** Reads lines until the first journal cursor line, then aborts. */
async function read(actor: PersonRow, sessionId: string, query: string): Promise<Line[]> {
  const ctl = new AbortController();
  const res = await app.request(`http://localhost/api/code/sessions/${sessionId}/stream${query}`, { headers: { cookie: cookieFor(actor) }, signal: ctl.signal });
  const reader = res.body!.getReader(); const lines: Line[] = []; let buffer = "";
  while (!lines.some((l) => l.type === "cursor")) {
    const chunk = await Promise.race([reader.read(), new Promise<never>((_, no) => setTimeout(() => no(new Error(`no cursor line, got ${JSON.stringify(lines)}`)), 2000))]);
    if (chunk.done) break;
    buffer += new TextDecoder().decode(chunk.value);
    const parts = buffer.split("\n"); buffer = parts.pop()!;
    for (const line of parts) lines.push(JSON.parse(line) as Line);
  }
  ctl.abort(); await reader.cancel().catch(() => undefined);
  return lines;
}

describe("the coding change journal", () => {
  test("an append and an edit are journaled; a rolled back write leaves no entry", () => {
    const { actor, first, second, session } = seed();
    expect(journal().map((r) => r.id)).toEqual([first.id, second.id]);
    replaceCodingMessageParts(actor.id, first.id, [text("Working")]);
    expect(journal().map((r) => r.id)).toEqual([second.id, first.id]);
    const before = journal();
    expect(() => sqlite.transaction(() => { appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("undone")] }); throw new Error("rollback"); })()).toThrow("rollback");
    expect(journal()).toEqual(before);
  });

  test("a reconnect with its journal cursor gets the edit made to a message it already holds", async () => {
    const { actor, session, first } = seed();
    const opened = await read(actor, session.id, "?after=0&since=0");
    const rev = opened.find((l) => l.type === "cursor")!.rev!;
    expect(rev).toBeGreaterThan(0);
    replaceCodingMessageParts(actor.id, first.id, [text("Working")]);
    const again = await read(actor, session.id, `?after=2&since=${rev}`);
    expect(again.filter((l) => l.type === "coding_message_update").map((l) => [l.data!.id, l.data!.parts[0]!.text])).toEqual([[first.id, "Working"]]);
    expect(again.find((l) => l.type === "cursor")!.rev!).toBeGreaterThan(rev);
  });

  test("another session's changes are never replayed", async () => {
    const { actor, session } = seed();
    const rev = (await read(actor, session.id, "?after=0&since=0")).find((l) => l.type === "cursor")!.rev!;
    seed();
    const again = await read(actor, session.id, `?after=2&since=${rev}`);
    expect(again.filter((l) => l.type !== "cursor")).toEqual([]);
  });
});
