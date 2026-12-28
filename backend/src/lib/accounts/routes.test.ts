// ACCT-UI-01a: the linked-account routes over the ACCT-STORE-01 store. The verifier is injected, so every route's
// verify-before-store behavior is observable; no route ever echoes the secret back. Style follows tests/gitConnections.test.ts.
import { beforeEach, expect, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, notificationDeliveries, people, sessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { listAccounts, secretFor } from "./store";
import { accountsRoutes, reportAccountFailure, setAccountVerifierForTests, setMailViewSessionForTests, type AccountVerifier } from "./routes";
import { resetDb } from "../../../tests/reset-db";
import type { PersonRow } from "@/types";
import { existsSync } from "node:fs";
import { dataDir } from "@/lib/paths";
import { mailIndexPath, openMailIndex } from "./mailIndex";
import { openLocalRuleStore } from "./mailRulesStore";
import { mailLocalRules } from "@/db/schema";

const SECRET = "blue-harvest-77"; // gitleaks:allow
const app = new OpenAPIHono();
app.route("/api/accounts", accountsRoutes);

// The fake verifier records every call verbatim (secret included) and answers with a fixed verdict per test.
const seen: { provider: string; account: string; secret: string }[] = [];
let verdict: { ok: true } | { ok: false } = { ok: true };
const fakeVerifier: AccountVerifier = {
  verify: async (input) => { seen.push(input); return verdict; },
};

function person(role = "owner"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Sage", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
// One session per person: the helpers below fetch many times, and the token hash is unique per row.
const cookieCache = new Map<string, Record<string, string>>();
function cookie(p: PersonRow) {
  const hit = cookieCache.get(p.id);
  if (hit) return hit;
  const token = `session-${p.id}`; const at = new Date().toISOString();
  db.insert(sessions).values({ id: `sess-${p.id}`, personId: p.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run();
  const headers = { "content-type": "application/json", cookie: `session=${token}` };
  cookieCache.set(p.id, headers);
  return headers;
}
// Hono matches the mounted base without a trailing slash, so "/" requests go to the bare path.
const url = (path: string) => `http://localhost/api/accounts${path === "/" ? "" : path}`;
const post = (path: string, p: PersonRow, body: unknown) =>
  app.request(url(path), { method: "POST", headers: cookie(p), body: JSON.stringify(body) });
const get = (path: string, p: PersonRow) => app.request(url(path), { headers: cookie(p) });
const del = (path: string, p: PersonRow) => app.request(url(path), { method: "DELETE", headers: cookie(p) });
const patch = (path: string, p: PersonRow, body: unknown) =>
  app.request(url(path), { method: "PATCH", headers: cookie(p), body: JSON.stringify(body) });
async function linkedId(res: Response): Promise<string> {
  return ((await res.json()) as { account: { id: string } }).account.id;
}
function stored(id: string) {
  return db.select().from(linkedAccounts).where(eq(linkedAccounts.id, id)).get()!;
}
const deliveries = (p: PersonRow) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, p.id)).all();
/** reportAccountFailure fires its trigger fire-and-forget (like shares.ts), so a test waits one macrotask for the delivery to land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

// reset-db.ts predates the linked_accounts table, so clear it here first, exactly like store.test.ts does, or resetDb trips the people foreign key.
beforeEach(() => { db.delete(linkedAccounts).run(); resetDb(); cookieCache.clear(); seen.length = 0; verdict = { ok: true }; setAccountVerifierForTests(fakeVerifier); });

test("link verifies before storing: a refused sign-in stores nothing, an accepted one calls the verifier once with the secret", async () => {
  const p = person();
  verdict = { ok: false };
  const bad = await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET });
  expect(bad.status).toBe(400);
  expect(listAccounts(p.id)).toHaveLength(0);
  verdict = { ok: true };
  const good = await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET });
  expect(good.status).toBe(200);
  expect(listAccounts(p.id)).toHaveLength(1);
  expect(seen).toHaveLength(2); // one call per POST, and the accepted one saw the secret exactly once
  expect(seen[1]).toEqual({ provider: "imap", account: "marlow@example.com", secret: SECRET });
});

test("responses are status only: neither the secret nor the word secret appears in any body", async () => {
  const p = person();
  const made = await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET });
  const postBody = JSON.stringify(await made.json());
  const getBody = JSON.stringify(await (await get("/", p)).json());
  for (const body of [postBody, getBody]) {
    expect(body).not.toContain(SECRET);
    expect(body.toLowerCase()).not.toContain("secret");
  }
});

test("an admin cannot list or revoke another person's account", async () => {
  const owner = person("owner");
  const admin = person("admin");
  const id = await linkedId(await post("/", owner, { provider: "imap", account: "marlow@example.com", secret: SECRET }));
  expect((((await (await get("/", admin)).json()) as { accounts: unknown[] }).accounts)).toHaveLength(0);
  const gone = await del(`/${id}`, admin);
  expect(gone.status).toBe(404);
  expect(stored(id).status).toBe("active");
});

test("the iCloud field rejects a normal password shape before the verifier runs and accepts an app password", async () => {
  const p = person();
  const bad = await post("/", p, { provider: "icloud", account: "sage@icloud.com", secret: "ApplePassword123" });
  expect(bad.status).toBe(400);
  expect(seen).toHaveLength(0);
  expect(listAccounts(p.id)).toHaveLength(0);
  const good = await post("/", p, { provider: "icloud", account: "sage@icloud.com", secret: "abcd-efgh-ijkl-mnop" });
  expect(good.status).toBe(200);
  expect(seen).toHaveLength(1);
});

test("replace swaps the secret only after a passed verify; a failed verify keeps the old one", async () => {
  const p = person();
  const id = await linkedId(await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET }));
  verdict = { ok: false };
  const failed = await post(`/${id}/replace`, p, { secret: "second-pass" });
  expect(failed.status).toBe(400);
  expect(secretFor(p, id, "mail_read")).toBe(SECRET);
  verdict = { ok: true };
  const done = await post(`/${id}/replace`, p, { secret: "second-pass" });
  expect(done.status).toBe(200);
  expect(secretFor(p, id, "mail_read")).toBe("second-pass");
});

test("patch changes only the verbs: hlc and updatedAt move and the secret stays readable", async () => {
  const p = person();
  const id = await linkedId(await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET }));
  const before = stored(id);
  const done = await patch(`/${id}`, p, { verbs: ["mail_read", "calendar_write"] });
  expect(done.status).toBe(200);
  const body = JSON.stringify(await done.json());
  expect(body).not.toContain(SECRET);
  expect(body.toLowerCase()).not.toContain("secret");
  const after = stored(id);
  expect(after.verbs).toEqual(["mail_read", "calendar_write"]);
  expect(after.hlc).not.toBe(before.hlc);
  expect(Date.parse(after.updatedAt)).toBeGreaterThanOrEqual(Date.parse(before.updatedAt));
  expect(secretFor(p, id, "calendar_write")).toBe(SECRET);
});

test("another person gets 404 on patch and nothing changes", async () => {
  const owner = person("owner");
  const stranger = person("member");
  const id = await linkedId(await post("/", owner, { provider: "imap", account: "marlow@example.com", secret: SECRET }));
  const before = stored(id);
  const denied = await patch(`/${id}`, stranger, { verbs: ["contacts_read"] });
  expect(denied.status).toBe(404);
  const after = stored(id);
  expect(after.verbs).toEqual(before.verbs);
  expect(after.hlc).toBe(before.hlc);
  expect(after.updatedAt).toBe(before.updatedAt);
});

test("patch refuses an empty list, a repeated verb, a revoked row and a non-password row", async () => {
  const p = person();
  const id = await linkedId(await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET }));
  const empty = await patch(`/${id}`, p, { verbs: [] });
  expect(empty.status).toBe(400);
  const repeat = await patch(`/${id}`, p, { verbs: ["mail_read", "mail_read"] });
  expect(repeat.status).toBe(400);
  expect(stored(id).verbs).toEqual(["mail_read"]);

  const oauthOwner = person("owner");
  const oauthId = await linkedId(await post("/", oauthOwner, { provider: "other", account: "nova@example.com", secret: SECRET }));
  db.update(linkedAccounts).set({ auth: "oauth" }).where(eq(linkedAccounts.id, oauthId)).run();
  const oauthPatch = await patch(`/${oauthId}`, oauthOwner, { verbs: ["calendar_read"] });
  // A password-only rule means an OAuth row is not updatable here, so the route answers as if the row were not theirs.
  expect(oauthPatch.status).toBe(404);
  expect(stored(oauthId).verbs).toEqual(["mail_read"]);

  const revokedId = await linkedId(await post("/", p, { provider: "fastmail", account: "sage@fastmail.com", secret: SECRET }));
  db.update(linkedAccounts).set({ status: "revoked", revokedAt: new Date().toISOString() }).where(eq(linkedAccounts.id, revokedId)).run();
  const revokedPatch = await patch(`/${revokedId}`, p, { verbs: ["contacts_write"] });
  expect(revokedPatch.status).toBe(404);
});

test("disconnect deletes the ciphertext: the column is empty and the row is revoked", async () => {
  const p = person();
  const id = await linkedId(await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET }));
  const ix = openMailIndex({ dataDir, personId: p.id, accountId: id }); ix.close();
  await openLocalRuleStore(p.id, id).createRule({ id: "r1", name: "R", when: { from: "x" }, then: { label: "news" } });
  const gone = await del(`/${id}`, p);
  expect(gone.status).toBe(200);
  expect(await gone.json()).toEqual({ success: true });
  expect(stored(id).secretEncrypted).toBe("");
  expect(stored(id).status).toBe("revoked");
  expect(existsSync(mailIndexPath({ dataDir, personId: p.id, accountId: id }))).toBe(false);
  expect(openLocalRuleStore(p.id, id).rules()).toEqual([]);
  expect(db.select().from(mailLocalRules).where(eq(mailLocalRules.accountId, id)).all()).toEqual([]);
});

test("turning off Read mail deletes its local search copy", async () => {
  const p = person(); const id = await linkedId(await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET }));
  const ix = openMailIndex({ dataDir, personId: p.id, accountId: id }); ix.close();
  const res = await patch(`/${id}`, p, { verbs: ["mail_send"] });
  expect(res.status).toBe(200);
  expect(existsSync(mailIndexPath({ dataDir, personId: p.id, accountId: id }))).toBe(false);
});

test("reportAccountFailure turns the row failing once and notifies the owner once", async () => {
  const p = person();
  const id = await linkedId(await post("/", p, { provider: "imap", account: "marlow@example.com", secret: SECRET }));
  const index = openMailIndex({ dataDir, personId: p.id, accountId: id }); index.close();
  await reportAccountFailure(p.id, id);
  await settle();
  expect(stored(id).status).toBe("failing");
  expect(existsSync(mailIndexPath({ dataDir, personId: p.id, accountId: id }))).toBe(false);
  const rows = deliveries(p);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.typeId).toBe("account.failing");
  expect(rows[0]!.text).toContain("could not sign in");
  await reportAccountFailure(p.id, id);
  await settle();
  expect(deliveries(p)).toHaveLength(1);
});

test("View in Home returns the text to the account's owner only", async () => {
  const owner = person();
  const other = person("adult");
  const id = await linkedId(await post("/", owner, { provider: "imap", account: "sage@example.com", secret: SECRET, verbs: ["mail_read"] }));
  const reads: string[] = [];
  setMailViewSessionForTests((async () => ({ read: async (messageId: string) => { reads.push(messageId); return { text: "Hello from the message.", truncated: false }; }, close: async () => {} })) as never);
  try {
    const mine = await get(`/${id}/mail-message?message_id=u1`, owner);
    expect(mine.status).toBe(200);
    expect(await mine.json()).toEqual({ text: "Hello from the message.", truncated: false });
    const theirs = await get(`/${id}/mail-message?message_id=u1`, other);
    expect(theirs.status).toBe(404);
    expect(reads).toEqual(["u1"]);
  } finally {
    setMailViewSessionForTests(null);
  }
});
