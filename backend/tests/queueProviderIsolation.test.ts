// A module registers its queue provider once, when it first loads. Many test files share one process, so a provider lost
// in one file is lost for every file after it: on 2026-12-14 one backend shard went red with 515 failures because
// codeSafety.test.ts first loaded the picture and music job modules while its rig had the queue isolated, and the rig's
// restore then dropped their providers. No picture, song or clip job started again in that process.
import { afterEach, expect, test } from "bun:test";
import { isolateQueueProvidersForTests, refreshHouseholdQueue, registerQueueProvider, registerStandingQueueProvider } from "@/lib/jobs/householdQueue";

let cleanups: Array<() => void> = [];
afterEach(() => { for (const undo of cleanups) undo(); cleanups = []; });

/** A provider with no jobs that counts how often the queue asks it. */
function counter() {
  const seen = { asks: 0 };
  return { seen, provider: () => { seen.asks += 1; return []; } };
}

test("a module that first loads while a test has the queue isolated keeps its provider after the restore", () => {
  const restore = isolateQueueProvidersForTests();
  const moduleLevel = counter();
  cleanups.push(registerStandingQueueProvider(moduleLevel.provider));
  restore();
  refreshHouseholdQueue();
  expect(moduleLevel.seen.asks).toBeGreaterThan(0);
});

test("a restore called a second time, later, does not drop a module's provider registered in between", () => {
  const restore = isolateQueueProvidersForTests();
  restore();
  const moduleLevel = counter();
  cleanups.push(registerStandingQueueProvider(moduleLevel.provider));
  restore();
  refreshHouseholdQueue();
  expect(moduleLevel.seen.asks).toBeGreaterThan(0);
});

test("a test's own provider still goes away with the restore", () => {
  const restore = isolateQueueProvidersForTests();
  const own = counter();
  cleanups.push(registerQueueProvider(own.provider));
  restore();
  refreshHouseholdQueue();
  expect(own.seen.asks).toBe(0);
});
