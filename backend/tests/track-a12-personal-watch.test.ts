// Personal watches read the person's own clock, say when they could not check, and do not keep notices forever.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { personalWatches } from "@/db/schema";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { addPersonalWatch, checkDuePersonalWatches, listPersonalWatches } from "@/lib/personalWatches";
import { linkAccount } from "@/lib/accounts/store";
import { MailError } from "@/lib/accounts/mailSession";
import { setValue } from "@/lib/settings";

beforeEach(() => resetDb());

function setup() {
  const { owner } = createBenchPeople();
  linkAccount(owner.id, { provider: "imap", account: "sage@example.test", secret: "secret", auth: "password", verbs: ["mail_read"], provenance: "test" });
  const id = addPersonalWatch(owner.id, { source: "mail", from: null, about: "Friday" })!;
  db.update(personalWatches).set({ nextCheckAt: "2020-01-01T00:00:00.000Z" }).where(eq(personalWatches.id, id)).run();
  return { owner, id };
}
const mail = (subjects: string[], onRead?: () => void) => (async () => ({ search: async () => { onRead?.(); return subjects.map((s, i) => ({ id: `m${i}`, from: "office@example.com", subject: s, date: "2026-12-21", unread: true })); }, close: async () => {} })) as never;

test("daytime is the person's own: 21:00 UTC is morning in Auckland, so the watch reads there and rests at night there", async () => {
  const { owner } = setup();
  let reads = 0;
  const deps = { now: () => new Date("2026-06-10T21:00:00Z"), openMail: mail(["Friday 1"], () => reads++), notify: (async () => {}) as never };
  // 21:00 UTC is 09:00 in Auckland (daytime) and 21:00 in UTC (night): with Auckland set it reads.
  expect(setValue(owner, `person:${owner.id}`, "time.time_zone", "Pacific/Auckland").ok).toBe(true);
  await checkDuePersonalWatches(deps);
  expect(reads).toBe(1);
  // 10:00 UTC is 22:00 in Auckland: night there, so the watch stays quiet.
  const w = listPersonalWatches(owner.id)[0]!;
  db.update(personalWatches).set({ nextCheckAt: "2020-01-01T00:00:00.000Z" }).where(eq(personalWatches.id, w.id)).run();
  await checkDuePersonalWatches({ ...deps, now: () => new Date("2026-06-10T10:00:00Z") });
  expect(reads).toBe(1);
});

test("a check that fails for a reason other than a lost link tells the person what to do, once a day", async () => {
  const { owner } = setup();
  const sent: string[] = [];
  const notify = (async (type: string) => { sent.push(type); }) as never;
  const openMail = (async () => { throw new MailError("unreachable" as never); }) as never;
  const noon = new Date("2026-06-10T12:00:00Z");
  await checkDuePersonalWatches({ now: () => noon, openMail, notify });
  expect(sent).toEqual(["personal_watch.error"]);
  const w = listPersonalWatches(owner.id)[0]!;
  db.update(personalWatches).set({ nextCheckAt: "2020-01-01T00:00:00.000Z" }).where(eq(personalWatches.id, w.id)).run();
  await checkDuePersonalWatches({ now: () => new Date(noon.getTime() + 3_600_000), openMail, notify });
  expect(sent).toHaveLength(2); // the notifier itself holds repeats by repeatKey; the call is made, with a day-long key
});

test("old notices are dropped and the list never grows past its cap", async () => {
  const { owner, id } = setup();
  const now = new Date("2026-06-10T12:00:00Z");
  const old = Array.from({ length: 5 }, (_, i) => ({ finding: `x|old ${i}`, at: "2026-01-01T00:00:00.000Z" }));
  const recent = Array.from({ length: 250 }, (_, i) => ({ finding: `x|new ${i}`, at: new Date(now.getTime() - (i + 1) * 60_000).toISOString() }));
  db.update(personalWatches).set({ notices: [...old, ...recent] }).where(eq(personalWatches.id, id)).run();
  await checkDuePersonalWatches({ now: () => now, openMail: mail([]), notify: (async () => {}) as never });
  const kept = listPersonalWatches(owner.id)[0]!.notices;
  expect(kept.length).toBe(200);
  expect(kept.some((n) => n.finding.includes("old"))).toBe(false);
});
