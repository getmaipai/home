// AGENT-ACTION-BENCH-01: the two seams the live-model bench uses to put fakes behind the account tools.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { browserAllowed, __setBrowserForBench } from "@/lib/stack/browserTool";
import { resetDb } from "../../../tests/reset-db";
import { linkAccount, listAccounts } from "./store";
import { __setSessionDepsForBench, openCalendarSessionFor, openMailSessionFor } from "./sessions";

db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
  id text primary key not null, person_id text not null references people(id), provider text not null, account text not null,
  label text, auth text not null, verbs text not null, granted_scopes text default '[]' not null, status text not null,
  expires_at text, last_checked_at text, secret_encrypted text not null, created_at text not null, revoked_at text,
  provenance text not null, hlc text not null, updated_at text not null
)`);

const input = { actor: { role: "owner" }, band: "adult", surfaceClass: "written", spoken: false, bare: false };

beforeEach(() => resetDb());
afterEach(() => {
  __setSessionDepsForBench(null);
  __setBrowserForBench({ http: null, configured: null });
  resetDb();
});

describe("session seam", () => {
  test("an installed opener answers for mail and calendar", async () => {
    const owner = createBenchPeople().owner;
    linkAccount(owner.id, { provider: "imap.example.com", account: "marlow@example.com", label: "Mail", auth: "password", verbs: ["mail_read"], secret: "plain-sample-credential-value", provenance: "Linked in Settings" });
    const account = listAccounts(owner.id)[0]!;
    const mail = { tag: "fake-mail" };
    const cal = { tag: "fake-cal" };
    __setSessionDepsForBench({ openImap: (async () => mail) as never, openCaldav: (async () => cal) as never });
    expect(await openMailSessionFor(owner, account, "mail_read")).toBe(mail as never);
    expect(await openCalendarSessionFor(owner, account, "mail_read")).toBe(cal as never);
  });
});

describe("browser seam", () => {
  test("configured true or false decides the offer, null falls back to the stack url", () => {
    __setBrowserForBench({ http: null, configured: true });
    expect(browserAllowed(input)).toBe(true);
    __setBrowserForBench({ http: null, configured: false });
    expect(browserAllowed(input)).toBe(false);
    __setBrowserForBench({ http: null, configured: null });
    expect(browserAllowed(input)).toBe(false);
  });
});
