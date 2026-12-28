import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";

import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { resetDb } from "../../../tests/reset-db";
import { dataDir } from "@/lib/paths";
import { mailIndexPath, openMailIndex } from "./mailIndex";
import { MailError } from "./mailSession";
import { openMailSessionFor } from "./sessions";
import { linkAccount, listAccounts } from "./store";

beforeEach(() => resetDb());
afterEach(() => resetDb());

test("a refused mail sign-in deletes the local copy and marks the account failing", async () => {
  const owner = createBenchPeople().owner;
  const account = linkAccount(owner.id, { provider: "icloud", account: "sage@example.com", label: "Mail", auth: "password", verbs: ["mail_read"], secret: "secret-xyz", provenance: "Linked in Settings" });
  const key = { dataDir, personId: owner.id, accountId: account.id };
  openMailIndex(key).close();
  // A server that is only slow keeps the copy.
  await expect(openMailSessionFor(owner, account, "mail_read", { deps: { openImap: async () => { throw new MailError("timed_out"); } } })).rejects.toThrow();
  expect(existsSync(mailIndexPath(key))).toBe(true);
  await expect(openMailSessionFor(owner, account, "mail_read", { deps: { openImap: async () => { throw new MailError("not_connected"); } } })).rejects.toThrow();
  expect(existsSync(mailIndexPath(key))).toBe(false);
  expect(listAccounts(owner.id)[0]!.status).toBe("failing");
});
