// CODE-09 first cut: the chat list's Code filter (GET /api/conversations?kind=workspace) carries what the Code list needs, from the one session read:
// status, needs-you, folder, model, tier, last activity. The Needs you filter is server side with paging; the totals, the archived count and the folder
// search all come after the one workspaceReadableBy gate, and a refused person gets the same bytes whoever they are. No second store.
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq, isNotNull } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, codingSessions, conversations, people, sessions } from "@/db/schema";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { setHouseholdSettingValue } from "@/lib/settings";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { createConversation, listConversationPage } from "@/lib/conversationHistory";
import { listCodingSessions } from "@/lib/codingSessions";
import { conversationsRoutes } from "@/routes/conversations";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes);
const now = "2026-12-22T12:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(now) + minutes * 60_000).toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
}
const folder = (name: string) => ({ kind: "hub_folder" as const, path: `projects/${name}`, base_branch: "main", work_branch: `maipai/${name}` });
function addSession(id: string, personId: string, extra: Partial<typeof codingSessions.$inferInsert> = {}) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: folder("alpha-site"), environmentId: "cenv-localxx", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:testxx", updatedAt: now, ...extra }).run();
}
const review = (id: string, done = false) => ({ type: "review" as const, request_id: id, summary: "look at this", ...(done ? { done: true } : {}) });
function addReview(sessionId: string, personId: string, open: number, done = 0) {
  for (let i = 0; i < open; i++) appendCodingMessage({ sessionId, personId, role: "agent", parts: [{ type: "text", text: "Done." }, review(`${sessionId}-o${i}`)] });
  for (let i = 0; i < done; i++) appendCodingMessage({ sessionId, personId, role: "agent", parts: [review(`${sessionId}-d${i}`, true)] });
}
const cookies = new Map<string, string>();
function signIn(actor: PersonRow): string {
  const known = cookies.get(actor.id); if (known) return known;
  const token = `token-${actor.id}`;
  db.insert(sessions).values({ id: `auth-${actor.id}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now, lastSeenAt: now } as never).run();
  cookies.set(actor.id, `session=${token}`);
  return `session=${token}`;
}
const get = (cookie: string, query: string) => app.request(`http://localhost/api/conversations?${query}`, { headers: { cookie } });
const bytes = async (res: Response) => ({ status: res.status, body: await res.text() });
const flag = (on: boolean) => setHouseholdSettingValue("coding.read_from_parts", on);
beforeEach(() => { resetDb(); cookies.clear(); setCodeTranscriptShadowForTest(null); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); flag(false); });

type Row = Record<string, unknown> & { id: string; coding_session_id: string };
const page = (actor: PersonRow, options: Parameters<typeof listConversationPage>[3] = {}, p: Parameters<typeof listConversationPage>[4] = { limit: 100 }, query?: string, person?: string) =>
  listConversationPage(actor, person, query, { kind: "workspace", view: "code", ...options }, p);

function seedMix(actor: PersonRow, count: number, withReviews = true): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `csess-mix${String(i).padStart(3, "0")}`;
    const state = i % 5 === 0 ? "needs_you" : i % 5 === 1 ? "working" : i % 5 === 2 ? "done" : "idle";
    addSession(id, actor.id, { state, lastActivityAt: at(i) });
    ensureWorkspaceConversation(actor, id);
    if (withReviews && i % 7 === 3) addReview(id, actor.id, 1 + (i % 2), 1); // a review nobody marked reviewed waits on the owner whatever the state
    ids.push(id);
  }
  return ids;
}


// CODE-09 slice 3: the chat sidebar's Needs you and Archived chips. One definition: the number on a chip is the total the same answer carries, and it equals the rows the chip lists,
// for each band; a person the gate refuses gets the bare empty page with no total key, so no chip shows a count.
function world() {
  const owner = addPerson("person-c9ownerxxxxxxxxx", "adult");
  const teen = addPerson("person-c9teenxxxxxxxxxx", "teen"); const child = addPerson("person-c9childxxxxxxxxx", "child");
  const demoted = addPerson("person-c9demotedxxxxxxx", "adult");
  seedMix(owner, 40);
  for (const id of ["csess-arch0xxxxxx", "csess-arch1xxxxxx"]) { addSession(id, owner.id, { archivedAt: at(60), state: "done" }); ensureWorkspaceConversation(owner, id); }
  addSession("csess-demoted0xxxx", demoted.id, { state: "needs_you" }); ensureWorkspaceConversation(demoted, "csess-demoted0xxxx");
  db.update(people).set({ role: "teen" }).where(eq(people.id, demoted.id)).run();
  return { owner, teen, child, demoted: db.select().from(people).where(eq(people.id, demoted.id)).get()! as PersonRow };
}
type Body = { items: Row[]; next_cursor: string | null; needs_you_total?: number; archived_total?: number };
async function all(cookie: string, query: string): Promise<Body> {
  const items: Row[] = []; let cursor: string | null = null; let last: Body = { items: [], next_cursor: null };
  do { last = await (await get(cookie, `${query}&limit=7${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).json() as Body; items.push(...last.items); cursor = last.next_cursor; } while (cursor);
  return { ...last, items };
}

describe("code-09-filter: the chips' counts and lists come from one definition", () => {
  test("code-09-filter: for an adult owner the Needs you total equals the Needs you list across pages, and the Archived total equals the archived list", async () => {
    const { owner } = world(); const cookie = signIn(owner);
    const needs = await all(cookie, "kind=workspace&view=code&needs_you=1");
    const archived = await all(cookie, "kind=workspace&view=code&archived=only");
    expect(needs.items.length).toBeGreaterThan(8);
    expect(needs.needs_you_total).toBe(needs.items.length);
    for (const r of needs.items) { expect(r.coding_session_needs_you).toBe(true); expect(r.archived).toBe(false); }
    expect(archived.items.map((r) => r.coding_session_id).sort()).toEqual(["csess-arch0xxxxxx", "csess-arch1xxxxxx"]);
    expect(archived.archived_total).toBe(2);
    expect(needs.archived_total).toBe(2); expect(archived.needs_you_total).toBe(needs.needs_you_total); // the chips keep both numbers whichever one is chosen
  });
  test("code-09-filter: a teen, a child and a demoted owner get exactly the bare empty page for every chip, with no total key, whatever exists", async () => {
    const { teen, child, demoted } = world();
    const want = JSON.stringify({ items: [], next_cursor: null });
    for (const who of [teen, child, demoted]) for (const q of ["kind=workspace&view=code&limit=30", "kind=workspace&view=code&limit=30&needs_you=1", "kind=workspace&view=code&limit=30&archived=only"]) {
      expect({ who: who.role, q, ...(await bytes(await get(signIn(who), q))) }).toEqual({ who: who.role, q, status: 200, body: want });
    }
  });
  test("code-09-filter: one person's chip numbers never include another person's sessions", async () => {
    const { owner } = world(); const other = addPerson("person-c9otherxxxxxxxxx", "adult");
    addSession("csess-other0xxxxxx", other.id, { state: "needs_you" }); ensureWorkspaceConversation(other, "csess-other0xxxxxx");
    addSession("csess-other1xxxxxx", other.id, { archivedAt: at(70) }); ensureWorkspaceConversation(other, "csess-other1xxxxxx");
    const mine = await all(signIn(owner), "kind=workspace&view=code"); const theirs = await all(signIn(other), "kind=workspace&view=code");
    expect(theirs.needs_you_total).toBe(1); expect(theirs.archived_total).toBe(1);
    expect(mine.items.map((r) => r.coding_session_id)).not.toContain("csess-other0xxxxxx");
    expect(mine.archived_total).toBe(2);
  });
  test("code-09-filter: a trashed session leaves both chips, the count and the list together", async () => {
    const { owner } = world(); const cookie = signIn(owner);
    const before = await all(cookie, "kind=workspace&view=code&archived=only");
    db.update(codingSessions).set({ deletedAt: at(80) }).where(eq(codingSessions.id, "csess-arch0xxxxxx")).run();
    const after = await all(cookie, "kind=workspace&view=code&archived=only");
    expect(before.items).toHaveLength(2); expect(after.items).toHaveLength(1); expect(after.archived_total).toBe(1);
  });
});
