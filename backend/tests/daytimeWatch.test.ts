import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { addPersonalWatch, checkDuePersonalWatches, listPersonalWatches } from "@/lib/personalWatches";
import { linkAccount } from "@/lib/accounts/store";

beforeEach(() => resetDb());

test("a daytime watch sends at most one notice per check and never reads at night", async () => {
  const { owner } = createBenchPeople();
  linkAccount(owner.id, { provider: "imap", account: "sage@example.test", secret: "secret", auth: "password", verbs: ["mail_read"], provenance: "test" });
  addPersonalWatch(owner.id, { source: "mail", from: null, about: "Friday" });
  let reads = 0;
  const notices: unknown[] = [];
  const openMail = (async () => ({ search: async () => { reads += 1; return [1, 2, 3].map((n) => ({ id: `m${n}`, from: "office@example.com", subject: `Friday ${n}`, date: "2026-12-21", unread: true })); }, close: async () => {} })) as never;
  const deps = (at: Date) => ({ now: () => at, openMail, notify: (async (...a: unknown[]) => { notices.push(a); }) as never });
  const later = new Date(listPersonalWatches(owner.id)[0]!.nextCheckAt);
  const noon = new Date(later.getFullYear(), later.getMonth(), later.getDate() + 1, 12);
  await checkDuePersonalWatches(deps(new Date(noon.getFullYear(), noon.getMonth(), noon.getDate(), 23)));
  expect(reads).toBe(0);
  await checkDuePersonalWatches(deps(noon));
  expect(reads).toBe(1);
  expect(notices).toHaveLength(1);
});
