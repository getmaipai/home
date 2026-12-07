// ACCT-LINK-01: the real link verifier over the IMAP seam, exercised through the routes with a fake openImap so no test
// ever touches the network. The fake records every call's creds and preset host and either hands back a fake session or
// throws, exactly like the adapter. Style follows routes.test.ts.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { linkedAccounts, people, sessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { listAccounts, secretFor } from "./store";
import { accountsRoutes, setAccountVerifierForTests } from "./routes";
import { createLinkVerifier } from "./linkVerify";
import { type ImapPreset } from "./imap";
import { MailError, type MailCreds, type MailSession } from "./mailSession";
import type { PresetStore } from "./presets";
import { resetDb } from "../../../tests/reset-db";
import type { PersonRow } from "@/types";

const SECRET = "abcd-efgh-ijkl-mnop";
const ICLOUD_HOST = "imap.mail.me.com";
const FASTMAIL_HOST = "imap.fastmail.com";
const app = new OpenAPIHono();
app.route("/api/accounts", accountsRoutes);

// The fake openImap records what it was called with (creds verbatim, plus the preset host) and answers per test with a
// closable fake session or a throw. It is cast to the real signature; only the two first arguments are ever read.
const calls: { creds: MailCreds; host: string }[] = [];
let openBehavior: (creds: MailCreds, preset: ImapPreset) => Promise<MailSession> = async () => ({ close: async () => {} }) as unknown as MailSession;
const fakeOpenImap = async (creds: MailCreds, preset: ImapPreset): Promise<MailSession> => {
  calls.push({ creds, host: preset.host });
  return openBehavior(creds, preset);
};
const install = (presets?: PresetStore) =>
  setAccountVerifierForTests(createLinkVerifier({ openImap: fakeOpenImap, ...(presets === undefined ? {} : { presets }) }));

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
const url = (path: string) => `http://localhost/api/accounts${path === "/" ? "" : path}`;
const post = (path: string, p: PersonRow, body: unknown) =>
  app.request(url(path), { method: "POST", headers: cookie(p), body: JSON.stringify(body) });

beforeEach(() => { db.delete(linkedAccounts).run(); resetDb(); cookieCache.clear(); calls.length = 0; openBehavior = async () => ({ close: async () => {} }) as unknown as MailSession; install(); });
afterEach(() => { setAccountVerifierForTests(null); });

test("good login stores: one call to the iCloud host, the account is listed and its secret round-trips", async () => {
  const p = person();
  const res = await post("/", p, { provider: "icloud", account: "sage@example.com", secret: SECRET });
  expect(res.status).toBe(200);
  const rows = listAccounts(p.id);
  expect(rows).toHaveLength(1);
  expect(secretFor(p, rows[0]!.id, "mail_read")).toBe(SECRET);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.host).toBe(ICLOUD_HOST);
  expect(calls[0]!.creds).toEqual({ user: "sage@example.com", secret: SECRET });
});

test("bad login stores nothing: a MailError gives a plain what-to-do 400 with exactly one attempt, no retry", async () => {
  const p = person();
  openBehavior = async () => { throw new MailError("failed"); };
  const res = await post("/", p, { provider: "icloud", account: "sage@example.com", secret: SECRET });
  expect(res.status).toBe(400);
  const body = (await res.json()) as { error: string };
  expect(body.error).toContain("app password");
  expect(listAccounts(p.id)).toHaveLength(0);
  expect(calls).toHaveLength(1);
});

test("iCloud rejects a non-app-password shape before any session opens", async () => {
  const p = person();
  const res = await post("/", p, { provider: "icloud", account: "sage@example.com", secret: "My-Apple-Password1" });
  expect(res.status).toBe(400);
  expect(calls).toHaveLength(0);
  expect(listAccounts(p.id)).toHaveLength(0);
});

test("fastmail uses its own host; an unconfigured other-server preset refuses without opening", async () => {
  const p = person();
  const res = await post("/", p, { provider: "fastmail", account: "marlow@example.com", secret: "pass-word-99" });
  expect(res.status).toBe(200);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.host).toBe(FASTMAIL_HOST);
  expect(calls[0]!.host).not.toBe(ICLOUD_HOST);
  // A store whose read() returns null models an admin who has not set the other server yet.
  const emptyStore: PresetStore = { read: () => null, write: () => {} };
  install(emptyStore);
  const other = await post("/", p, { provider: "other", account: "nova@example.com", secret: "pass-word-99" });
  expect(other.status).toBe(400);
  expect(calls).toHaveLength(1);
  expect(listAccounts(p.id)).toHaveLength(1);
});

test("no secret in any response: neither body mentions it and the console never printed it", async () => {
  const p = person();
  const log = spyOn(console, "log"); const err = spyOn(console, "error"); const warn = spyOn(console, "warn");
  const good = await post("/", p, { provider: "icloud", account: "sage@example.com", secret: SECRET });
  expect(good.status).toBe(200);
  openBehavior = async () => { throw new MailError("failed"); };
  const bad = await post("/", p, { provider: "icloud", account: "nova@example.com", secret: SECRET });
  expect(bad.status).toBe(400);
  for (const body of [JSON.stringify(await good.json()), JSON.stringify(await bad.json())]) {
    expect(body).not.toContain(SECRET);
  }
  for (const spy of [log, err, warn]) {
    for (const call of spy.mock.calls) {
      expect(call.map(String).join(" ")).not.toContain(SECRET);
    }
  }
  log.mockRestore(); err.mockRestore(); warn.mockRestore();
});

test("no server text: an Error message from the adapter never reaches the response body", async () => {
  const p = person();
  openBehavior = async () => { throw new Error("AUTHENTICATIONFAILED secret-server-text"); };
  const res = await post("/", p, { provider: "icloud", account: "sage@example.com", secret: SECRET });
  expect(res.status).toBe(400);
  const body = JSON.stringify(await res.json());
  expect(body).not.toContain("AUTHENTICATIONFAILED secret-server-text");
  expect(body).not.toContain(SECRET);
});
