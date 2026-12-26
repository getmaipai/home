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

/** Number of SQL statements prepared or queried while fn runs. */
function statementsOf<T>(fn: () => T): { n: number; value: T } {
  let n = 0;
  const realPrepare = sqlite.prepare.bind(sqlite) as (...a: unknown[]) => unknown;
  const realQuery = sqlite.query.bind(sqlite) as (...a: unknown[]) => unknown;
  const prepare = spyOn(sqlite, "prepare").mockImplementation(((...args: unknown[]) => { n++; return realPrepare(...args); }) as never);
  const query = spyOn(sqlite, "query").mockImplementation(((...args: unknown[]) => { n++; return realQuery(...args); }) as never);
  try { const value = fn(); return { n, value }; } finally { prepare.mockRestore(); query.mockRestore(); }
}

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

// The default path: every caller of kind=workspace that does not send view=code (the chat Code filter, the mobile drawer, the activity feed) gets the bytes and the
// statements it got before CODE-09. The counts and the key list were taken from the code before this change (a differential run over 15 owner, teen and child calls,
// equal in bytes and in statements); a change that runs the new work for every caller turns these red.
const OLD_ROW_KEYS = ["id", "coding_session_id", "coding_session_state", "surface", "placement", "companion_id", "device_id", "title", "pinned", "archived", "folder_id", "turn_count", "last_turn_at", "created_at", "coding_session_unread", "preview"];
const OLD_WORKSPACE_STATEMENTS = 5; const OLD_REFUSED_STATEMENTS = 1;
describe("the default workspace list is what it was before CODE-09", () => {
  const plainWorkspace = (actor: PersonRow, options: Parameters<typeof listConversationPage>[3] = {}) => listConversationPage(actor, undefined, undefined, { kind: "workspace", ...options }, { limit: 30 });
  test("without view=code a row has exactly the old keys, there are no totals, and the statements do not grow with the sessions", () => {
    const small = addPerson("person-dfsmallxxxxxxxxx", "adult"); seedMix(small, 3);
    plainWorkspace(small);
    const a = statementsOf(() => plainWorkspace(small));
    for (const row of a.value.items as unknown as Row[]) expect(Object.keys(row)).toEqual(OLD_ROW_KEYS);
    expect((a.value as { totals?: unknown }).totals).toBeUndefined();
    expect(a.n).toBe(OLD_WORKSPACE_STATEMENTS);
    resetDb(); setHouseholdSettingValue("coding.enabled", true);
    const big = addPerson("person-dfbigxxxxxxxxxxx", "adult"); seedMix(big, 30);
    plainWorkspace(big);
    expect(statementsOf(() => plainWorkspace(big)).n).toBe(OLD_WORKSPACE_STATEMENTS);
  });
  test("the route's default body has only items and next_cursor, and an archived or search call keeps the old filtering", async () => {
    const actor = addPerson("person-dfroutexxxxxxxxx", "adult"); seedMix(actor, 12);
    db.update(conversations).set({ archived: true }).where(eq(conversations.codingSessionId, "csess-mix004")).run();
    const body = await (await get(signIn(actor), "kind=workspace&limit=30")).json() as Record<string, unknown> & { items: Row[] };
    expect(Object.keys(body).sort()).toEqual(["items", "next_cursor"]);
    expect(body.items).toHaveLength(11);
    const only = await (await get(signIn(actor), "kind=workspace&limit=30&archived=only")).json() as { items: Row[] };
    expect(only.items.map((r) => r.coding_session_id)).toEqual(["csess-mix004"]);
    expect(plainWorkspace(actor, { archived: "include" }).items).toHaveLength(12);
  });
  test("a refused person without view=code does the one statement it did, and with view=code none", () => {
    const teen = addPerson("person-dfteenxxxxxxxxxx", "teen");
    plainWorkspace(teen);
    expect(statementsOf(() => plainWorkspace(teen)).n).toBe(OLD_REFUSED_STATEMENTS);
    expect(statementsOf(() => plainWorkspace(teen, { view: "code" })).n).toBe(0);
  });
  test("view=code is refused without kind=workspace, and needs_you=1 is refused without view=code", async () => {
    const cookie = signIn(addPerson("person-dfflagsxxxxxxxxx", "adult"));
    expect((await get(cookie, "view=code&limit=30")).status).toBe(400);
    expect((await get(cookie, "kind=workspace&view=other&limit=30")).status).toBe(400);
    expect((await get(cookie, "kind=workspace&needs_you=1&limit=30")).status).toBe(400);
  });
});

describe("the row fields come from the one session read", () => {
  test("a workspace row carries state, folder, tier, mode, model, reviews waiting and needs-you; chat rows and the plain list keep their keys", () => {
    const actor = addPerson("person-fvfieldsxxxxxxxx", "adult");
    addSession("csess-axxxxxx", actor.id, { state: "working", tier: "boost", mode: "auto_edit", modelId: "model-x", repo: folder("alpha-site"), lastActivityAt: at(5) });
    addSession("csess-bxxxxxx", actor.id, { state: "idle", repo: { kind: "github", full_name: "example/widgets", base_branch: "main", work_branch: "maipai/w" }, lastActivityAt: at(6) });
    for (const id of ["csess-axxxxxx", "csess-bxxxxxx"]) ensureWorkspaceConversation(actor, id);
    addReview("csess-bxxxxxx", actor.id, 2, 1);
    createConversation(actor, { surface: "chat" });
    const items = page(actor).items as unknown as Row[];
    const a = items.find((r) => r.coding_session_id === "csess-axxxxxx")!; const b = items.find((r) => r.coding_session_id === "csess-bxxxxxx")!;
    expect(a).toMatchObject({ coding_session_state: "working", coding_session_tier: "boost", coding_session_mode: "auto_edit", coding_session_model_id: "model-x", coding_session_reviews_waiting: 0, coding_session_needs_you: false, coding_session_repo: { kind: "hub_folder", path: "projects/alpha-site" } });
    expect(b).toMatchObject({ coding_session_state: "idle", coding_session_reviews_waiting: 2, coding_session_needs_you: true, coding_session_repo: { kind: "github", full_name: "example/widgets" } });
    expect(typeof a.coding_session_last_activity_at).toBe("string");
    const plain = listConversationPage(actor, undefined, undefined, {}, { limit: 30 }).items as unknown as Array<Record<string, unknown>>;
    for (const row of plain) for (const key of Object.keys(row)) expect(key.startsWith("coding_session_") && !["coding_session_id", "coding_session_state"].includes(key)).toBe(false);
  });
  test("needs-you is the state or an open review; a marked-reviewed review does not count", () => {
    const actor = addPerson("person-fvneedsxxxxxxxxx", "adult");
    addSession("csess-statexxxxxx", actor.id, { state: "needs_you" }); addSession("csess-revxxxxxx", actor.id, { state: "idle" }); addSession("csess-donexxxxxx", actor.id, { state: "idle" }); addSession("csess-nonexxxxxx", actor.id, { state: "done" });
    for (const id of ["csess-statexxxxxx", "csess-revxxxxxx", "csess-donexxxxxx", "csess-nonexxxxxx"]) ensureWorkspaceConversation(actor, id);
    addReview("csess-revxxxxxx", actor.id, 1, 0); addReview("csess-donexxxxxx", actor.id, 0, 3);
    const byId = new Map((page(actor).items as unknown as Row[]).map((r) => [r.coding_session_id, r]));
    expect([...byId].map(([id, r]) => [id, r.coding_session_needs_you])).toEqual(expect.arrayContaining([["csess-statexxxxxx", true], ["csess-revxxxxxx", true], ["csess-donexxxxxx", false], ["csess-nonexxxxxx", false]]));
    expect(byId.get("csess-donexxxxxx")!.coding_session_reviews_waiting).toBe(0);
  });
  test("the chat rows and the plain array path are byte-identical to before (no new key, no total)", async () => {
    const actor = addPerson("person-fvplainxxxxxxxxx", "adult"); const cookie = signIn(actor);
    addSession("csess-pxxxxxx", actor.id); ensureWorkspaceConversation(actor, "csess-pxxxxxx"); createConversation(actor, { surface: "chat" });
    const paged = await (await get(cookie, "limit=30")).json() as { items: Array<Record<string, unknown>> } & Record<string, unknown>;
    expect(Object.keys(paged).sort()).toEqual(["items", "next_cursor"]);
    for (const row of paged.items) expect(Object.keys(row).filter((k) => k.startsWith("coding_session_")).sort()).toEqual(["coding_session_id", "coding_session_state"]);
    const legacy = await (await get(cookie, "")).json();
    expect(Array.isArray(legacy)).toBe(true);
  });
});

describe("totals, archived count and the Needs you filter", () => {
  test("the totals count non-archived needs-you and archived sessions, after the trash filter", () => {
    const actor = addPerson("person-fvtotalsxxxxxxxx", "adult");
    seedMix(actor, 12);
    addSession("csess-archxxxxxx", actor.id, { state: "needs_you", archivedAt: at(50), lastActivityAt: at(40) }); ensureWorkspaceConversation(actor, "csess-archxxxxxx");
    addSession("csess-gonexxxxxx", actor.id, { state: "needs_you", lastActivityAt: at(60) }); ensureWorkspaceConversation(actor, "csess-gonexxxxxx");
    db.update(codingSessions).set({ deletedAt: at(61) }).where(eq(codingSessions.id, "csess-gonexxxxxx")).run(); // the trashed one counts nowhere
    const result = page(actor) as unknown as { totals?: { needsYou: number; archived: number }; items: Row[] };
    const expectedNeeds = (result.items as Row[]).filter((r) => r.coding_session_needs_you === true).length;
    expect(result.totals).toEqual({ needsYou: expectedNeeds, archived: 1 });
    expect(expectedNeeds).toBeGreaterThan(0);
    expect(result.items.map((r) => r.coding_session_id)).not.toContain("csess-archxxxxxx");
  });
  test("an owner with no workspace at all gets the bare empty page, no total key", async () => {
    const actor = addPerson("person-fvemptyxxxxxxxxx", "adult");
    expect(await bytes(await get(signIn(actor), "kind=workspace&view=code&limit=30"))).toEqual({ status: 200, body: JSON.stringify({ items: [], next_cursor: null }) });
  });
  test("the route carries needs_you_total and archived_total beside the items", async () => {
    const actor = addPerson("person-fvrouteecxxxxxxx", "adult"); const cookie = signIn(actor);
    seedMix(actor, 10); addSession("csess-archxxxxxx", actor.id, { archivedAt: at(50) }); ensureWorkspaceConversation(actor, "csess-archxxxxxx");
    const body = await (await get(cookie, "kind=workspace&view=code&limit=30")).json() as { items: Row[]; next_cursor: string | null; needs_you_total: number; archived_total: number };
    expect(body.needs_you_total).toBe(body.items.filter((r) => r.coding_session_needs_you === true).length);
    expect(body.archived_total).toBe(1);
    const only = await (await get(cookie, "kind=workspace&view=code&limit=30&archived=only")).json() as { items: Row[]; needs_you_total: number; archived_total: number };
    expect(only.items.map((r) => r.coding_session_id)).toEqual(["csess-archxxxxxx"]);
    expect(only.needs_you_total).toBe(body.needs_you_total); expect(only.archived_total).toBe(1);
  });
  test("needs_you=1 is server side: only sessions that wait, in the list's order, across pages, and the count equals the rows at 40 sessions", async () => {
    const actor = addPerson("person-fvfilterxxxxxxxx", "adult"); const cookie = signIn(actor);
    seedMix(actor, 40);
    const all = (page(actor).items as unknown as Row[]).filter((r) => r.coding_session_needs_you === true).map((r) => r.coding_session_id);
    expect(all.length).toBeGreaterThan(8);
    const collected: string[] = []; let cursor: string | null = null; let total = -1; let pages = 0;
    do {
      const body = await (await get(cookie, `kind=workspace&view=code&needs_you=1&limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).json() as { items: Row[]; next_cursor: string | null; needs_you_total: number };
      for (const r of body.items) expect(r.coding_session_needs_you).toBe(true);
      collected.push(...body.items.map((r) => r.coding_session_id)); cursor = body.next_cursor; total = body.needs_you_total; pages++;
    } while (cursor);
    expect(collected).toEqual(all);
    expect(total).toBe(all.length);
    expect(pages).toBe(Math.ceil(all.length / 5));
  });
  test("page edges: a page of exactly the matching count has no next cursor, one fewer leaves exactly one more", () => {
    const actor = addPerson("person-fvedgesxxxxxxxxx", "adult");
    seedMix(actor, 31);
    const n = (page(actor, { needsYou: true }, { limit: 100 }).items).length;
    expect(n).toBeGreaterThan(3);
    expect(page(actor, { needsYou: true }, { limit: n }).nextCursor).toBeNull();
    const first = page(actor, { needsYou: true }, { limit: n - 1 });
    expect(first.items).toHaveLength(n - 1); expect(first.nextCursor).not.toBeNull();
    expect(page(actor, { needsYou: true }, { limit: n - 1, cursor: first.nextCursor }).items).toHaveLength(1);
    expect((page(actor, {}, { limit: 100 }) as unknown as { totals: { needsYou: number } }).totals.needsYou).toBe(n);
  });
  test("a bad needs_you value is refused, and it does nothing without kind=workspace&view=code", async () => {
    const actor = addPerson("person-fvbadxxxxxxxxxxx", "adult"); const cookie = signIn(actor);
    expect((await get(cookie, "kind=workspace&view=code&needs_you=2&limit=30")).status).toBe(400);
    expect((await get(cookie, "needs_you=1&limit=30")).status).toBe(400);
  });
});

describe("the gate: the same bytes for a teen, a child, a demoted owner and an admin on a child's data", () => {
  function world() {
    const owner = addPerson("person-fvgateownerxxxxx", "owner"); const admin = addPerson("person-fvgateadminxxxxx", "admin");
    const child = addPerson("person-fvgatechildxxxxx", "child"); const teen = addPerson("person-fvgateteenxxxxxx", "teen");
    const demoted = addPerson("person-fvgatedemotedxxx", "adult");
    for (const o of [owner, demoted]) { addSession(`s-${o.id}`, o.id, { state: "needs_you", archivedAt: null, repo: folder("alpha-site"), lastActivityAt: at(3) }); ensureWorkspaceConversation(o, `s-${o.id}`); addSession(`s-arch-${o.id}`, o.id, { archivedAt: at(9) }); ensureWorkspaceConversation(o, `s-arch-${o.id}`); }
    db.update(people).set({ role: "teen" }).where(eq(people.id, demoted.id)).run();
    return { owner, admin, child, teen, demoted: db.select().from(people).where(eq(people.id, demoted.id)).get()! as PersonRow };
  }
  const QUERIES = ["kind=workspace&view=code&limit=30", "kind=workspace&view=code&limit=30&needs_you=1", "kind=workspace&view=code&limit=30&archived=only", "kind=workspace&view=code&limit=30&archived=include&q=alpha-site", "kind=workspace&view=code&limit=30&q=alpha"];
  test("the body is exactly { items: [], next_cursor: null }, byte for byte, for all four, whatever the query", async () => {
    const { owner, admin, child, teen, demoted } = world();
    const want = JSON.stringify({ items: [], next_cursor: null });
    for (const q of QUERIES) {
      for (const [who, cookie, extra] of [["teen", signIn(teen), ""], ["child", signIn(child), ""], ["demoted owner", signIn(demoted), ""], ["admin on child", signIn(admin), `&person=${child.id}`], ["owner on child", signIn(owner), `&person=${child.id}`], ["admin on demoted", signIn(admin), `&person=${demoted.id}`]] as const) {
        expect({ who, q, ...(await bytes(await get(cookie, q + extra))) }).toEqual({ who, q, status: 200, body: want });
      }
    }
    const ok = await (await get(signIn(owner), "kind=workspace&view=code&limit=30")).json() as { items: unknown[]; needs_you_total?: number };
    expect(ok.items).toHaveLength(1); expect(ok.needs_you_total).toBe(1); // the adult owner still sees theirs
  });
  test("a refused person's request does the same work whether or not the data they cannot see exists (no signal in the statements)", () => {
    const { admin, child, teen, demoted } = world();
    const give = (owner: PersonRow) => { addSession(`csess-extra${owner.id.slice(-6).replace(/[^a-z0-9]/g, "z")}`, owner.id, { state: "needs_you" }); };
    // The demoted owner already has workspaces; the child and the teen get one too, so every refusal has something behind it.
    give(child); give(teen);
    const runs = () => [
      statementsOf(() => page(teen)).n, statementsOf(() => page(child)).n, statementsOf(() => page(demoted)).n, statementsOf(() => page(admin, {}, { limit: 30 }, undefined, child.id)).n,
      statementsOf(() => page(demoted, { needsYou: true }, { limit: 30 }, "alpha")).n, statementsOf(() => page(admin, { archived: "only" }, { limit: 30 }, "alpha", demoted.id)).n,
    ];
    const withData = runs();
    db.delete(conversations).where(isNotNull(conversations.codingSessionId)).run(); db.delete(codingMessages).run(); db.delete(codingSessions).run();
    expect(runs()).toEqual(withData);
    expect(withData.slice(0, 3)).toEqual([withData[0]!, withData[0]!, withData[0]!]); // teen, child and demoted owner: the very same work
  });
  test("a teen searching a folder name gets nothing, and the owner's folder search returns no snippet of coding output", async () => {
    const { owner, teen } = world();
    appendCodingMessage({ sessionId: `s-${owner.id}`, personId: owner.id, role: "agent", parts: [{ type: "text", text: "secret-output-marker in alpha-site" }] });
    expect((await (await get(signIn(teen), "kind=workspace&view=code&limit=30&q=alpha-site")).json() as { items: unknown[] }).items).toEqual([]);
    const body = await (await get(signIn(owner), "kind=workspace&view=code&limit=30&q=alpha-site")).text();
    expect(JSON.parse(body).items).toHaveLength(1);
    expect(body).not.toContain("secret-output-marker");
    expect(body).not.toContain("snippet");
  });
});

describe("folder search sits in the one search builder, inside the gated set", () => {
  test("a folder name or a repository matches; another person's folders never do", () => {
    const actor = addPerson("person-fvsearchxxxxxxxx", "adult"); const other = addPerson("person-fvsearchotherxxxx", "adult");
    addSession("csess-f1xxxxxx", actor.id, { title: "One", repo: folder("alpha-site") }); addSession("csess-f2xxxxxx", actor.id, { title: "Two", repo: { kind: "github", full_name: "example/widgets", base_branch: "main", work_branch: "m/w" } }); addSession("csess-f3xxxxxx", actor.id, { title: "Three", repo: folder("zeta") });
    addSession("csess-oxxxxxx", other.id, { title: "Other", repo: folder("alpha-site") });
    for (const id of ["csess-f1xxxxxx", "csess-f2xxxxxx", "csess-f3xxxxxx"]) ensureWorkspaceConversation(actor, id); ensureWorkspaceConversation(other, "csess-oxxxxxx");
    const ids = (q: string) => (page(actor, {}, { limit: 30 }, q).items as unknown as Row[]).map((r) => r.coding_session_id).sort();
    expect(ids("alpha-site")).toEqual(["csess-f1xxxxxx"]); expect(ids("widgets")).toEqual(["csess-f2xxxxxx"]); expect(ids("ZETA")).toEqual(["csess-f3xxxxxx"]); expect(ids("nothing-here")).toEqual([]);
    expect(ids("Two")).toEqual(["csess-f2xxxxxx"]); // titles still match
  });
});

/** The session ids bound by each open-review count statement while fn runs. */
function reviewCountBindings<T>(fn: () => T): { bound: string[][]; value: T } {
  const bound: string[][] = [];
  const realQuery = sqlite.query.bind(sqlite) as (...a: unknown[]) => { all: (...p: unknown[]) => unknown };
  const query = spyOn(sqlite, "query").mockImplementation(((sql: string, ...rest: unknown[]) => {
    const stmt = realQuery(sql, ...rest);
    if (!String(sql).includes("json_each")) return stmt;
    return { all: (...params: unknown[]) => { bound.push(params.slice(1) as string[]); return stmt.all(...params); } };
  }) as never);
  try { const value = fn(); return { bound, value }; } finally { query.mockRestore(); }
}
describe("the open-review count covers the page and the non-archived sessions, never the whole archive", () => {
  test("the default Code list binds only non-archived ids, in one statement; an archived page binds its own ids in a second", () => {
    const actor = addPerson("person-fvscopexxxxxxxxx", "adult"); const ids = seedMix(actor, 40);
    const archivedIds = ids.slice(0, 15);
    db.update(conversations).set({ archived: true }).where(eq(conversations.personId, actor.id)).run();
    db.update(conversations).set({ archived: false }).where(eq(conversations.personId, actor.id)).run();
    for (const id of archivedIds) db.update(conversations).set({ archived: true }).where(eq(conversations.codingSessionId, id)).run();
    page(actor); // warm
    const live = reviewCountBindings(() => page(actor, {}, { limit: 100 }));
    expect(live.bound).toHaveLength(1);
    expect(live.bound[0]!.sort()).toEqual(ids.slice(15).sort());
    const small = reviewCountBindings(() => page(actor, { archived: "only" }, { limit: 4 }));
    expect(small.bound).toHaveLength(2);
    expect(small.bound[0]!.some((id) => archivedIds.includes(id))).toBe(false);
    expect(small.bound[1]).toHaveLength(4); expect(small.bound[1]!.every((id) => archivedIds.includes(id))).toBe(true);
    const filtered = reviewCountBindings(() => page(actor, { archived: "only", needsYou: true }, { limit: 100 }));
    expect(filtered.bound).toHaveLength(1); expect(filtered.bound[0]).toHaveLength(40);
  });
});

describe("statements per list call do not grow with the sessions", () => {
  for (const mode of [false, true]) {
    test(`3 sessions and 30 sessions run the same statements (read_from_parts ${mode ? "on" : "off"}), a page and the Needs you page`, () => {
      const measure = (size: number, options: { needsYou?: boolean; archived?: "only" } = {}) => {
        resetDb(); setCodeTranscriptShadowForTest(null); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); flag(mode);
        const actor = addPerson(`person-fvspy${size}${options.needsYou ? "n" : "x"}${mode ? "t" : "f"}xxxx`.slice(0, 24), "adult");
        seedMix(actor, size);
        return statementsOf(() => page(actor, options, { limit: 30 })).n;
      };
      expect(measure(30)).toBe(measure(3));
      expect(measure(30, { needsYou: true })).toBe(measure(3, { needsYou: true }));
      expect(measure(60)).toBe(measure(3)); // past the page size too
    });
  }
  test("a per-row review count is exactly what this pins against: a transcript-reading list reads once per session", () => {
    const actor = addPerson("person-fvspyrowxxxxxxxx", "adult"); seedMix(actor, 6);
    const { n: grouped } = statementsOf(() => page(actor, {}, { limit: 30 }));
    const { n: perRow } = statementsOf(() => { for (const s of listCodingSessions(actor)) void s.reviews_waiting; });
    expect(perRow).toBeGreaterThan(0); expect(grouped).toBeLessThan(40);
  });
  test("the plain chat list (no kind) keeps its statements: a constant, equal at 3 and 30 chats", () => {
    const run = (size: number) => { resetDb(); setHouseholdSettingValue("coding.enabled", true); const actor = addPerson(`person-fvplain${size}xxxxxxxxxx`.slice(0, 24), "adult"); for (let i = 0; i < size; i++) createConversation(actor, { surface: "chat" }); return statementsOf(() => listConversationPage(actor, undefined, undefined, {}, { limit: 30 })).n; };
    const small = run(3); expect(run(30)).toBe(small);
    expect(small).toBe(PLAIN_LIST_STATEMENTS);
  });
});
const PLAIN_LIST_STATEMENTS = 3; // the conversations read, the one grouped aggregate, and last_kind's newest-turn read (plus one job read when a chat has a turn); constant at any size

describe("parity with the Code app's own list for the same sessions (differential)", () => {
  test("same sessions, same state, folder, tier, model, needs-you, unread, pin and archive; the same order apart from the pinned group", () => {
    const actor = addPerson("person-fvparityxxxxxxxx", "adult");
    addSession("csess-1xxxxxx", actor.id, { state: "working", lastActivityAt: at(10), tier: "boost", modelId: "m1", repo: folder("a-one") });
    addSession("csess-2xxxxxx", actor.id, { state: "needs_you", lastActivityAt: at(20), lastOpenedAt: at(1) });
    addSession("csess-3xxxxxx", actor.id, { state: "idle", lastActivityAt: at(30), pinnedAt: at(31) });
    addSession("csess-4xxxxxx", actor.id, { state: "done", lastActivityAt: at(40), lastOpenedAt: at(2) }); // settled after the owner looked: unread
    addSession("csess-5xxxxxx", actor.id, { state: "idle", lastActivityAt: at(50), archivedAt: at(51) });
    addSession("csess-6xxxxxx", actor.id, { state: "idle", lastActivityAt: at(60), deletedAt: at(61) });
    for (const id of ["csess-1xxxxxx", "csess-2xxxxxx", "csess-3xxxxxx", "csess-4xxxxxx", "csess-5xxxxxx"]) ensureWorkspaceConversation(actor, id);
    addReview("csess-1xxxxxx", actor.id, 2, 1);
    const codeApp = listCodingSessions(actor); // the Code app's own read: the trashed one is not in it
    const listed = page(actor, { archived: "include" }).items as unknown as Row[];
    expect(listed.map((r) => r.coding_session_id).sort()).toEqual(codeApp.map((s) => s.id).sort());
    for (const s of codeApp) {
      const r = listed.find((x) => x.coding_session_id === s.id)!;
      expect(r).toMatchObject({ coding_session_state: s.state, coding_session_tier: s.tier, coding_session_mode: s.mode, coding_session_reviews_waiting: s.reviews_waiting, coding_session_unread: s.unread, pinned: s.pinned_at !== null, archived: s.archived_at !== null, coding_session_needs_you: s.state === "needs_you" || s.reviews_waiting > 0 });
      expect(r.coding_session_repo).toMatchObject({ kind: s.repo.kind });
      expect(r.coding_session_model_id ?? null).toBe(s.model_id ?? null);
      expect(r.coding_session_last_activity_at).toBe(s.last_activity_at);
      expect(r.coding_session_pinned_at ?? null).toBe(s.pinned_at ?? null);
    }
    // order: pinned first, then session activity, newest first
    expect(page(actor).items.map((r) => r.coding_session_id)).toEqual(["csess-3xxxxxx", "csess-4xxxxxx", "csess-2xxxxxx", "csess-1xxxxxx"]);
  });
  test("a session with no chat row is left out of the library list and the route backfills it (a difference of one, by count)", async () => {
    const actor = addPerson("person-fvnochatxxxxxxxx", "adult"); const cookie = signIn(actor);
    addSession("csess-hasxxxxxx", actor.id); ensureWorkspaceConversation(actor, "csess-hasxxxxxx"); addSession("csess-lacksxxxxxx", actor.id);
    expect(page(actor).items).toHaveLength(1); expect(listCodingSessions(actor)).toHaveLength(2);
    expect(((await (await get(cookie, "kind=workspace&view=code&limit=30")).json()) as { items: unknown[] }).items).toHaveLength(2);
  });
});

describe("a Code filter row carries the Code list's own failure and waiting lines", () => {
  const stopped = (code: string) => ({ type: "stopped" as const, reason: "error" as const, code });
  const question = (id: string, text: string, answered?: string) => ({ type: "question" as const, request_id: id, question: text, options: ["x", "y"], ...(answered ? { answered } : {}) });
  function seedLines(actor: PersonRow) {
    const mk = (id: string, state: string, minutes: number, over: Partial<typeof codingSessions.$inferInsert> = {}) => { addSession(id, actor.id, { state: state as never, lastActivityAt: at(minutes), ...over }); ensureWorkspaceConversation(actor, id); };
    const say = (id: string, ...parts: object[]) => appendCodingMessage({ sessionId: id, personId: actor.id, role: "agent", parts: parts as never });
    mk("csess-lnask01", "needs_you", 1); say("csess-lnask01", { type: "text", text: "Hi" }, question("q1", "Which database?"));
    mk("csess-lnask02", "needs_you", 2); say("csess-lnask02", question("q2", "Old one", "x"), question("q3", "Newest one?"));
    mk("csess-lnask03", "needs_you", 3); say("csess-lnask03", { type: "text", text: "Reviewing" }, review("r-ln3"));
    mk("csess-lnfail1", "failed", 4); say("csess-lnfail1", stopped("engine_unreachable"));
    mk("csess-lnfail2", "failed", 5); say("csess-lnfail2", { type: "text", text: "no stop card" });
    mk("csess-lnidle1", "idle", 6); say("csess-lnidle1", stopped("engine_unreachable"));
    mk("csess-lnidle2", "idle", 7); say("csess-lnidle2", stopped("engine_unreachable")); say("csess-lnidle2", { type: "text", text: "Later good turn" });
    mk("csess-lnwork1", "working", 8); say("csess-lnwork1", { type: "text", text: "busy" });
    mk("csess-lnarch1", "failed", 9, { archivedAt: at(9) }); say("csess-lnarch1", stopped("engine_unreachable"));
    mk("csess-lnblock", "blocked", 10, { unattendedCycles: [{ reason: "Tests kept failing." }] as never });
    return ["csess-lnask01", "csess-lnask02", "csess-lnask03", "csess-lnfail1", "csess-lnfail2", "csess-lnidle1", "csess-lnidle2", "csess-lnwork1", "csess-lnarch1", "csess-lnblock"];
  }
  for (const mode of [false, true]) {
    test(`every row shows the same failure line, waiting line and Retry condition as the Code list (read_from_parts ${mode ? "on" : "off"})`, () => {
      flag(mode);
      const actor = addPerson("person-lnowner0000000", "adult");
      const ids = seedLines(actor);
      const old = new Map(listCodingSessions(actor).map((s) => [s.id, s]));
      const res = page(actor, { archived: "include" });
      expect(res.ok).toBe(true);
      const rows = (res as unknown as { items: Row[] }).items;
      expect(rows.length).toBe(ids.length);
      let compared = 0;
      for (const row of rows) {
        const s = old.get(row.coding_session_id)!;
        expect(row.coding_session_failure, `failure of ${s.id}`).toBe(s.failure);
        expect(row.coding_session_waiting_reason, `waiting line of ${s.id}`).toBe(s.waiting_reason);
        compared++;
      }
      expect(compared).toBe(ids.length);
      expect(old.get("csess-lnask01")!.waiting_reason).toBe("Which database?");
      expect(old.get("csess-lnask02")!.waiting_reason).toBe("Newest one?");
      expect(old.get("csess-lnfail1")!.failure).not.toBeNull();
      expect(old.get("csess-lnidle2")!.failure).toBeNull();
      expect(old.get("csess-lnblock")!.failure).toBe("Tests kept failing.");
    });
  }
  test("the statements for these lines do not grow with the sessions, failed and waiting ones included", () => {
    const measure = (size: number) => {
      resetDb(); setCodeTranscriptShadowForTest(null); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); flag(false);
      const actor = addPerson(`person-lnspy${size}xxxxxxxx`.slice(0, 24), "adult");
      for (let i = 0; i < size; i++) {
        const id = `csess-lns${String(i).padStart(4, "0")}`;
        addSession(id, actor.id, { state: (["failed", "needs_you", "idle", "done"] as const)[i % 4], lastActivityAt: at(i) }); ensureWorkspaceConversation(actor, id);
        appendCodingMessage({ sessionId: id, personId: actor.id, role: "agent", parts: (i % 4 === 1 ? [question(`q${i}`, "Which?")] : [stopped("engine_unreachable")]) as never });
      }
      return statementsOf(() => page(actor, {}, { limit: 60 })).n;
    };
    expect(measure(30)).toBe(measure(4));
    expect(measure(60)).toBe(measure(4));
  });
  test("the default Code list is untouched: its row still carries the same keys", () => {
    const actor = addPerson("person-lndefault00000", "adult"); seedLines(actor);
    expect(Object.keys(listCodingSessions(actor)[0]!)).toContain("waiting_reason");
  });
});
