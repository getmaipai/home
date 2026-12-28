/** Local mail rules end to end through the real IMAP adapter over a fake mailbox. No network. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import type { PersonRow } from "@/lib/memoryIngestion";
import { resetDb } from "../../../tests/reset-db";
import { ICLOUD_PRESET, mailSyncsSettled, openImapSession, type ImapLike } from "./imap";
import { undoLocalRuleFiring, type MailRule, type MailRuleActions } from "./mailRules";
import { openLocalRuleStore } from "./mailRulesStore";
import type { MailSession } from "./mailSession";
import { linkAccount } from "./store";
import { openImapOrganizeSession } from "./imapOrganize";
import { journalRunnersFor } from "./journalRunners";
import { undoJournalEntry } from "./changeJournal";
import { runMailTool } from "./mailTool";
import { checkMailRules } from "./mailRulesCheck";
import { fakeMailbox } from "../../../tests/fake-mailbox";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };
let owner: PersonRow;
let accountId: string;
let dataDir: string;

beforeEach(() => {
  resetDb();
  owner = createBenchPeople().owner;
  accountId = linkAccount(owner.id, { provider: "icloud", account: CREDS.user, label: "Mail", auth: "password", verbs: ["mail_read", "mail_send"], secret: CREDS.secret, provenance: "Linked in Settings" }).id;
  dataDir = mkdtempSync(join(tmpdir(), "mail-rules-"));
});
afterEach(async () => {
  await mailSyncsSettled();
  rmSync(dataDir, { recursive: true, force: true });
  resetDb();
});

const open = (client: ImapLike) => openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => client, mailIndex: { dataDir, personId: owner.id, accountId } });
const sync = async (session: MailSession) => { session.refreshIndex!(); await mailSyncsSettled(); };
const addRule = (then: MailRule["then"]) => openLocalRuleStore(owner.id, accountId).add!({ id: "r1", name: "Shop", when: { from: "shop" }, then, status: "approved", approvedAt: "2020-01-01T00:00:00Z" });
const actionsFor = (session: MailSession): MailRuleActions => ({
  label: (id, label) => session.ruleLabel!(id, label),
  unlabel: (id, label, at) => session.ruleUnlabel!(id, label, at),
  move: (id, folder) => session.ruleMove!(id, folder),
  restoreMove: (id, folder, at) => session.ruleRestoreMove!(id, folder, at),
  archive: (id) => session.ruleArchive!(id),
  unarchive: (id, at) => session.ruleUnarchive!(id, at),
});

describe("rule firings through the IMAP adapter", () => {
  for (const [name, then, folder] of [["move and label", { moveTo: "Promotions", label: "shop" }, "Promotions"], ["archive", { archive: true }, "Archive"]] as const) {
    test(`${name}: undo finds the message where it went, and it is not moved again`, async () => {
      const box = fakeMailbox([{ messageId: "<sale@shop.example.net>", from: "news@shop.example.net" }]);
      addRule(then);
      const session = await open(box.client);
      await sync(session);
      expect(box.where("<sale@shop.example.net>")).toBe(folder);
      const store = openLocalRuleStore(owner.id, accountId);
      const firing = store.log()[0]!;
      expect(await undoLocalRuleFiring(store, firing.id!, actionsFor(session))).toBe(true);
      expect(box.where("<sale@shop.example.net>")).toBe("INBOX");
      expect(box.flags("<sale@shop.example.net>")).not.toContain("shop");
      // The restored message has a new UID; the rule must still leave it alone.
      await sync(session);
      expect(box.where("<sale@shop.example.net>")).toBe("INBOX");
    });
  }

  test("archive from a search moves the message, and journal undo brings it back", async () => {
    const box = fakeMailbox([{ messageId: "<sale@shop.example.net>", from: "news@shop.example.net" }]);
    const run = {};
    const deps = {
      openSession: () => open(box.client),
      openOrganize: () => openImapOrganizeSession(CREDS, ICLOUD_PRESET, { createClient: () => box.organize }),
    };
    const call = (args: Record<string, unknown>, callId: string) => runMailTool({ actor: owner, band: "adult", args, callId, run, deps, write: { approved: true, context: [] } });
    expect((await call({ action: "search" }, "c1")).status).toBe("succeeded");
    const archived = await call({ action: "archive", id: "m1" }, "c2");
    expect(archived.status).toBe("succeeded");
    expect(box.where("<sale@shop.example.net>")).toBe("Archive");
    const entryId = (archived.result!.data as { undoId: string }).undoId;
    const runners = journalRunnersFor(owner, { openImapRestore: deps.openOrganize });
    expect(await undoJournalEntry({ personId: owner.id, entryId, runners })).toEqual({ ok: true });
    expect(box.where("<sale@shop.example.net>")).toBe("INBOX");
  });

  test("a short id stays with the account its search used", async () => {
    const first = fakeMailbox([{ messageId: "<first@example.com>", from: "first@example.com" }]);
    const second = fakeMailbox([{ messageId: "<second@example.com>", from: "second@example.com" }]);
    const other = linkAccount(owner.id, { provider: "icloud", account: "other@example.com", label: "Other", auth: "password", verbs: ["mail_read"], secret: CREDS.secret, provenance: "Linked in Settings" }).id;
    const boxes: Record<string, ReturnType<typeof fakeMailbox>> = { [accountId]: first, [other]: second };
    const opened: string[] = [];
    const run = {};
    const deps = { openSession: (_creds: unknown, account: { id: string }) => { opened.push(account.id); return openImapSession(CREDS, ICLOUD_PRESET, { createClient: () => boxes[account.id]!.client }); } };
    const call = (args: Record<string, unknown>, callId: string) => runMailTool({ actor: owner, band: "adult", args, callId, run, deps });
    for (const account of [accountId, other]) await call({ action: "search", account }, `search-${account}`);
    // m1 came from the first account, m2 from the second; neither read names an account.
    for (const [id, account] of [["m1", accountId], ["m2", other]] as const) {
      opened.length = 0;
      await call({ action: "read", id }, `read-${id}`);
      expect(opened).toEqual([account]);
    }
    const wrong = await call({ action: "read", id: "m2", account: accountId }, "read-wrong");
    expect(wrong.status).not.toBe("succeeded");
  });

  test("the scheduled check runs rules on mail that arrives after the copy is complete", async () => {
    const box = fakeMailbox([{ messageId: "<old@example.com>", from: "marlow@example.com" }]);
    addRule({ moveTo: "Promotions" });
    await sync(await open(box.client));
    box.add("<new@shop.example.net>", "news@shop.example.net");
    await checkMailRules(() => open(box.client));
    await mailSyncsSettled();
    expect(box.where("<new@shop.example.net>")).toBe("Promotions");
    expect(box.where("<old@example.com>")).toBe("INBOX");
  });

  test("a search of a complete copy refreshes it, including read flags", async () => {
    const box = fakeMailbox([{ messageId: "<one@example.com>", from: "marlow@example.com" }]);
    const session = await open(box.client);
    await sync(session);
    expect((await session.search({}))[0]!.unread).toBe(true);
    await mailSyncsSettled();
    box.setFlags("<one@example.com>", ["\\Seen"]);
    await session.search({});
    await mailSyncsSettled();
    expect((await session.search({}))[0]!.unread).toBe(false);
  });

  test("undo fails honestly when the message is no longer where the rule put it", async () => {
    const box = fakeMailbox([{ messageId: "<sale@shop.example.net>", from: "news@shop.example.net" }]);
    addRule({ moveTo: "Promotions" });
    const session = await open(box.client);
    await sync(session);
    box.remove("<sale@shop.example.net>");
    const store = openLocalRuleStore(owner.id, accountId);
    const firing = store.log()[0]!;
    await expect(undoLocalRuleFiring(store, firing.id!, actionsFor(session))).rejects.toThrow();
    expect(store.log()[0]!.undone).toBeUndefined();
  });
});
