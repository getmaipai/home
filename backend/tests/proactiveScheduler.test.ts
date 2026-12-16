// W3-B part 1: the proactive check runner and its "a check broke" state. Setup follows tests/issues.test.ts (read issues and notification rows
// straight off the db) and tests/codingRig.ts (people inserted by hand, no HTTP setup needed).
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { listIssues } from "@/lib/issues";
import { createProactiveScheduler, type ProactiveCheck } from "@/lib/accounts/proactiveScheduler";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

const MINUTE = 60 * 1000;

let clock = new Date(2026, 9, 6, 10, 0);
const advance = (ms: number): void => { clock = new Date(clock.getTime() + ms); };

function person(role = "owner"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: role === "owner" ? "Sage" : "Marlow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}

/** A check that counts its runs and answers with whatever `outcome` says for this call. */
function makeCheck(owner: PersonRow, over: Partial<ProactiveCheck> & { outcomes?: Array<"ok" | "fail"> } = {}): ProactiveCheck & { runs: number } {
  const check = {
    id: over.id ?? "check-mail",
    personId: owner.id,
    mailboxLabel: over.mailboxLabel ?? "Work mail",
    everyMs: over.everyMs ?? 30 * MINUTE,
    runs: 0,
    async run(): Promise<void> {
      check.runs += 1;
      // A short script sticks to its last entry, so a check that keeps failing keeps failing until the test says otherwise.
      const outcome = over.outcomes ? over.outcomes[Math.min(check.runs - 1, over.outcomes.length - 1)]! : "ok";
      if (outcome === "fail") throw new Error("the provider said token expired for marlow@example.com");
    },
  };
  return check as ProactiveCheck & { runs: number };
}

const schedulerFor = (checks: () => ProactiveCheck[]) => createProactiveScheduler({ checks, now: () => clock });
const deliveriesFor = (p: PersonRow) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, p.id)).all();
const openIssues = () => listIssues();

beforeEach(() => { resetDb(); clock = new Date(2026, 9, 6, 10, 0); });

test("a failing check raises the broken state once and backs off exponentially, capped at six hours", async () => {
  const sage = person();
  const check = makeCheck(sage, { outcomes: ["fail"] });
  const scheduler = schedulerFor(() => [check]);

  await scheduler.tick(); // first tick: due immediately
  expect(check.runs).toBe(1);
  expect(deliveriesFor(sage).filter((row) => row.typeId === "proactive.check_failed")).toHaveLength(1);
  expect(openIssues()).toHaveLength(1);
  expect(openIssues()[0]).toMatchObject({ source: "proactive", key: "check_failed", severity: "warning", title: "A scheduled mail check is failing" });

  // One failure: the next run is everyMs * 2 away, so a tick inside that window does nothing.
  advance(30 * MINUTE);
  await scheduler.tick();
  expect(check.runs).toBe(1);

  advance(30 * MINUTE); // now exactly everyMs * 2 past the failure
  await scheduler.tick();
  expect(check.runs).toBe(2);
  // Still broken, still one report: the state is raised once, not again while it stays broken.
  expect(deliveriesFor(sage).filter((row) => row.typeId === "proactive.check_failed")).toHaveLength(1);
  expect(openIssues()).toHaveLength(1);

  // Second failure doubles again (everyMs * 4 from the last one), then everyMs * 8, then the six-hour cap holds it there.
  advance(2 * 60 * MINUTE); await scheduler.tick(); expect(check.runs).toBe(3);
  advance(4 * 60 * MINUTE); await scheduler.tick(); expect(check.runs).toBe(4);
  advance(8 * 60 * MINUTE); await scheduler.tick(); expect(check.runs).toBe(5);
  advance(6 * 60 * MINUTE); await scheduler.tick(); expect(check.runs).toBe(6); // capped: six hours after the last failure
});

test("a success clears the broken state, puts the check back on its normal gap, and resolves the Repairs item", async () => {
  const sage = person();
  const check = makeCheck(sage, { outcomes: ["fail", "ok"] });
  const scheduler = schedulerFor(() => [check]);

  await scheduler.tick();
  expect(openIssues()).toHaveLength(1);

  advance(60 * MINUTE); // past the backed-off window
  await scheduler.tick();
  expect(check.runs).toBe(2);
  expect(openIssues()).toHaveLength(0); // resolved: nothing is failing any more

  // Back on the normal everyMs, not the backed-off one.
  advance(30 * MINUTE);
  await scheduler.tick();
  expect(check.runs).toBe(3);

  // Failing again later is news again: the transition is per outage, not per check.
  const broken = makeCheck(sage, { id: "check-mail-2", outcomes: ["fail"] });
  await schedulerFor(() => [broken]).tick();
  expect(deliveriesFor(sage).filter((row) => row.typeId === "proactive.check_failed")).toHaveLength(2);
});

test("one failing check does not stop another, and each keeps its own state", async () => {
  const sage = person();
  const marlow = person("adult");
  const bad = makeCheck(sage, { id: "check-sage", mailboxLabel: "Sage work mail", outcomes: ["fail"] });
  const good = makeCheck(marlow, { id: "check-marlow", mailboxLabel: "Marlow personal mail" });
  const scheduler = schedulerFor(() => [bad, good]);

  await scheduler.tick();
  expect(bad.runs).toBe(1);
  expect(good.runs).toBe(1); // the failing one ran too, in the same tick
  expect(openIssues()).toHaveLength(1);
  expect(deliveriesFor(sage)).toHaveLength(1);
  expect(deliveriesFor(marlow)).toHaveLength(0); // a healthy check tells nobody anything

  // The healthy one is back on its own gap; the broken one waits out its backoff.
  advance(30 * MINUTE);
  await scheduler.tick();
  expect(good.runs).toBe(2);
  expect(bad.runs).toBe(1);
});

test("the household Repairs text holds no mailbox, address or person name", async () => {
  const sage = person();
  const check = makeCheck(sage, { mailboxLabel: "Lease renewal inbox", outcomes: ["fail"] });
  await schedulerFor(() => [check]).tick();

  const issue = openIssues()[0]!;
  for (const line of [issue.title, issue.detail]) {
    expect(line).not.toContain("Lease renewal");
    expect(line).not.toContain("example.com");
    expect(line).not.toContain("Sage");
    expect(line).not.toContain("marlow");
  }
  expect(issue.fix).toBeNull();

  // The owner's own line is the one that names the account, and nothing else leaks into it.
  const note = deliveriesFor(sage)[0]!;
  expect(note.text).toContain("Lease renewal inbox");
  expect(note.text).not.toContain("token expired");
  expect(note.text).not.toContain("example.com");
});

test("a check removed from the list drops its state and stops counting as failing", async () => {
  const sage = person();
  let current: ProactiveCheck[] = [makeCheck(sage, { outcomes: ["fail"] })];
  const scheduler = schedulerFor(() => current);

  await scheduler.tick();
  expect(openIssues()).toHaveLength(1);

  current = []; // the account was disconnected
  await scheduler.tick();
  expect(openIssues()).toHaveLength(0);

  // Coming back starts fresh: due at once, no leftover failure count.
  const fresh = makeCheck(sage, { id: "check-mail", outcomes: ["fail"] });
  current = [fresh];
  await scheduler.tick();
  expect(fresh.runs).toBe(1);
  advance(60 * MINUTE); // everyMs * 2, the first backoff step from a clean slate
  await scheduler.tick();
  expect(fresh.runs).toBe(2);
});
