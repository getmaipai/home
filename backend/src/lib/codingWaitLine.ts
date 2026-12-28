// P2 concurrency made visible: why a Code turn is queued, said in one plain sentence on the session view, with the number that matters.
// The reason codes are the queue's own (`coding.*` caps and the local tier holds); this file only words them. No other person's name, session or
// count ever appears: "Home allows 4 at a time" is a household number, not someone's activity (RULES.md 6a).
import { jobQueueCopy, type JobQueueAudience, type JobQueueReason } from "@/lib/jobQueueCopy";

export type WaitKind = "household_external_cap" | "person_external_cap" | "household_cap" | "person_cap" | "local_tier" | "queue";
const LOCAL_TIER = new Set(["held_coding", "tier_no_room", "tier_ask", "max_window", "max_drain", "heavy_slot", "max_hold", "profile_lowered", "quiet_wait", "cooldown_wait", "aged_guard", "fairness_wait"]);

export function waitKindOf(reason: string | null | undefined): WaitKind {
  switch (reason) {
    case "coding.max_external_sessions": return "household_external_cap";
    case "coding.person.max_external_sessions": return "person_external_cap";
    case "coding.max_sessions": return "household_cap";
    case "coding.person.max_sessions": return "person_cap";
    default: return reason && LOCAL_TIER.has(reason) ? "local_tier" : "queue";
  }
}

export interface WaitNumbers { householdExternalCap: number; personExternalCap: number | null }
const sessions = (n: number): string => `${n} ${n === 1 ? "session" : "sessions"}`;

/** The sentence under the composer and on the session view. `reason` is the queue's code; a child gets the plain "waiting for its turn" copy. */
export function waitLine(reason: string | null | undefined, audience: JobQueueAudience, numbers: WaitNumbers, position: number | null = null): { kind: WaitKind; line: string } {
  const kind = waitKindOf(reason);
  if (audience !== "adult") return { kind, line: jobQueueCopy("queued", (reason ?? "queue") as JobQueueReason, position, null, audience) };
  switch (kind) {
    case "household_external_cap": return { kind, line: `Waiting for the home limit: Home lets ${sessions(numbers.householdExternalCap)} with outside agents work at once, and they are all busy. This one starts by itself when one finishes, or tap Cancel.` };
    case "person_external_cap": return { kind, line: `Waiting for your own limit: you can have ${sessions(numbers.personExternalCap ?? 1)} with outside agents working at once. This one starts when one of yours finishes, or tap Cancel.` };
    // The local lane keeps the queue's own words (the local caps and the tier holds, with their minutes): the reason code still tells the screen which one it is.
    default: return { kind, line: jobQueueCopy("queued", (reason ?? "queue") as JobQueueReason, position, null, audience) };
  }
}
