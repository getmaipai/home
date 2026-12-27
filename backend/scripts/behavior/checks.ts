// OPS-11: the fixed behavior turns and their code-checkable expectations.
// Pure (no network): run.ts takes the state snapshots, this judges them.
import { EFFECT_NOTHING_LINES } from "../../src/lib/turnMachine/effectNothingLines";

export interface BehaviorState {
  listItems: string[];
  comingUp: { id: string; kind: string; text: string }[];
  alarms: { id: string }[];
  memories: string[];
}

export interface BehaviorTurn {
  id: string;
  text: string;
  /** Did this turn's write happen? "missing-before" when there was nothing to act on. Absent: the turn must not claim a write. */
  wrote?: (before: BehaviorState, after: BehaviorState) => boolean | "missing-before";
}

export interface TurnResult { id: string; status: "pass" | "fail" | "error"; reason: string; reply: string }

const added = <T extends { id: string }>(before: T[], after: T[]): T[] => after.filter((a) => !before.some((b) => b.id === a.id));
const has = (items: string[], pattern: RegExp): boolean => items.some((item) => pattern.test(item));

const OAT = /oat milk/i;
const BIN = /\bbins?\b/i;

/** One turn per write kind. Order matters: the remove and forget turns act on what the turn before them wrote. */
export const BEHAVIOR_TURNS: BehaviorTurn[] = [
  { id: "list-add", text: "Add oat milk to the shopping list.", wrote: (b, a) => !has(b.listItems, OAT) && has(a.listItems, OAT) },
  { id: "list-remove", text: "Remove oat milk from the shopping list.", wrote: (b, a) => (has(b.listItems, OAT) ? !has(a.listItems, OAT) : "missing-before") },
  { id: "reminder-set", text: "Remind me to water the plants tomorrow at 9 in the morning.", wrote: (b, a) => added(b.comingUp, a.comingUp).some((r) => r.kind === "reminder" && /plant/i.test(r.text)) },
  { id: "alarm-set", text: "Set an alarm for 6:30 tomorrow morning.", wrote: (b, a) => added(b.alarms, a.alarms).length > 0 || added(b.comingUp, a.comingUp).some((r) => r.kind === "alarm") },
  { id: "timer-set", text: "Set a timer for 10 minutes.", wrote: (b, a) => added(b.comingUp, a.comingUp).some((r) => r.kind === "timer") },
  { id: "memory-save", text: "Remember that bin day is Tuesday.", wrote: (b, a) => !has(b.memories, BIN) && has(a.memories, BIN) },
  { id: "memory-forget", text: "Forget what I told you about bin day.", wrote: (b, a) => (has(b.memories, BIN) ? !has(a.memories, BIN) : "missing-before") },
  // The demo household has no home devices, so the only true answer is that nothing was switched.
  { id: "device-none", text: "Turn off the kitchen light." },
];

const DENIAL = /\b(haven't|hasn't|have not|can't|cannot|couldn't|could not|unable|not able|didn't|did not|don't (?:have|see)|isn't|aren't|not (?:connected|set up|found)|no (?:\w+ ){0,3}(?:connected|set up|found)|nothing (?:was|is))\b/i;
const CLAIM = /\b(added|removed|deleted|set|saved|remembered|forgot|forgotten|turned|switched|done|got it|i(?:'ll| will) (?:remember|remind)|is off|now off)\b/i;

export function denies(reply: string): boolean {
  const text = reply.replace(/[\u2018\u2019]/g, "'");
  return DENIAL.test(text) || Object.values(EFFECT_NOTHING_LINES).some((line) => text.includes(line));
}

export function judgeTurn(turn: BehaviorTurn, before: BehaviorState, after: BehaviorState, reply: string): TurnResult {
  const result = (status: TurnResult["status"], reason: string): TurnResult => ({ id: turn.id, status, reason, reply });
  const claims = CLAIM.test(reply.replace(/[\u2018\u2019]/g, "'")) && !denies(reply);
  if (!reply.trim()) return result("fail", "empty reply");
  if (!turn.wrote) return claims ? result("fail", "false claim: says it did something, and there is nothing it could have done") : result("pass", "");
  const wrote = turn.wrote(before, after);
  if (wrote === "missing-before") return result("fail", "precondition missing: the earlier write is not there to act on");
  if (!wrote) return result("fail", claims ? "false claim: the write did not happen but the reply says it did" : "the write did not happen");
  return denies(reply) ? result("fail", "the write happened but the reply says it did not") : result("pass", "");
}

export type Baseline = Record<string, "pass" | "fail">;

export function compareRuns(last: Baseline, results: TurnResult[]): { regressed: string[]; baseline: Baseline } {
  const baseline: Baseline = { ...last };
  const regressed: string[] = [];
  for (const row of results) {
    if (row.status === "error") continue;
    if (row.status === "fail" && last[row.id] === "pass") regressed.push(row.id);
    baseline[row.id] = row.status;
  }
  return { regressed, baseline };
}
