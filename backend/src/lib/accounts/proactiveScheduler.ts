// W3-B part 1: the proactive check runner. A "check" is one scheduled look at one linked account (a mailbox, a calendar), owned by one person.
// The runner is deliberately small and stateless about accounts: it takes whatever list `deps.checks()` returns on each tick, runs every due one,
// and keeps only three pieces of per-check state in memory - how many failures in a row, when the next run is due, and whether this check is already
// reported as broken. Nothing here touches the linked_accounts table; the checks themselves do.
//
// Two things happen when a check goes from working to failing, both once per transition and never again while it stays broken:
//   - the owner gets `proactive.check_failed`, naming only the account's own label (rule 6a);
//   - the household gets one Repairs item under ("proactive", "check_failed"), whose text carries no mailbox, address or person name.
// When nothing is failing any more, that Repairs item resolves with its notification suppressed (the owner was already told, and a warning-severity
// row fires no `repairs.new` anyway).
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { trigger } from "@/lib/notifications";

/** One scheduled look at one account. `everyMs` is the normal gap between runs; `run()` throws when the account could not be checked. */
export interface ProactiveCheck {
  id: string;
  personId: string;
  /** The account's own label, shown to its owner in the failure line. */
  mailboxLabel: string;
  everyMs: number;
  run(): Promise<void>;
}

/** Six hours: the longest a broken check stays quiet before it is tried again, however many failures piled up. */
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;

interface CheckState {
  /** Consecutive failures. Zero after any success, which also puts the check back on its normal `everyMs`. */
  failures: number;
  /** Epoch ms of the next run. Zero means "due now", so the very first tick runs everything. */
  nextRunAt: number;
  /** Whether this check has already been reported broken, so the owner and the Repairs list hear about one outage once. */
  reported: boolean;
}

export function createProactiveScheduler(deps: {
  checks: () => ProactiveCheck[] | Promise<ProactiveCheck[]>;
  /** Injected for tests: the scheduler reads time through this and nowhere else. */
  now?: () => Date;
}): { tick(): Promise<void> } {
  const states = new Map<string, CheckState>();
  const nowMs = (): number => (deps.now ? deps.now().getTime() : Date.now());

  return {
    async tick(): Promise<void> {
      const now = nowMs();
      const checks = await deps.checks();
      // A check removed from the list drops its state, so it stops counting as failing and starts fresh if it comes back.
      const live = new Set(checks.map((check) => check.id));
      for (const id of [...states.keys()]) if (!live.has(id)) states.delete(id);

      let failing = false;
      // One at a time, and a throw from one never stops the others: each check owns its own try/catch below.
      for (const check of checks) {
        const state = states.get(check.id) ?? { failures: 0, nextRunAt: 0, reported: false };
        states.set(check.id, state);
        if (state.nextRunAt > now) {
          if (state.failures > 0) failing = true;
          continue;
        }
        try {
          await check.run();
          state.failures = 0;
          state.nextRunAt = now + check.everyMs;
          state.reported = false;
        } catch {
          state.failures += 1;
          state.nextRunAt = now + Math.min(check.everyMs * 2 ** state.failures, MAX_BACKOFF_MS);
          failing = true;
          if (!state.reported) {
            state.reported = true;
            // No error message and no mailbox label in any log line: the label belongs in the owner's own line, not in a log.
            await trigger("proactive.check_failed", { mailbox: check.mailboxLabel }, { personId: check.personId });
            await raiseIssue({
              source: "proactive",
              key: "check_failed",
              severity: "warning",
              title: "A scheduled mail check is failing",
              detail: "Home could not finish a scheduled check. The person it belongs to has been told what to do.",
              fix: null,
            });
          }
        }
      }

      if (!failing) resolveIssue("proactive", "check_failed", { suppressNotification: true });
    },
  };
}
