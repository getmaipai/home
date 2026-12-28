// P2-GAPB: the "full access" level for outside coding agents (Claude Code, Codex). It extends the existing brake mode `do` (the one auto_edit uses) and adds no
// mechanism: Home's brake answers yes to a read, file write or command that stays inside the session's own folder, so the program asks nothing there. It never
// touches the fence: a path outside the folder is denied (not asked), the operating system fence and the network list stay, and pushes, new hosts and pull
// requests still ask. The programs stay in their own asking mode (Claude `default`, Codex `read-only`); their bypass and full-access modes remain refused.
// It is chosen per session by the adult who owns it, never a default, never accepted on create and never kept as a person preference.
import { isOutsideAgentAudience } from "@/lib/audience";
import { hubFenceLine, fenceRefusalOf } from "@/lib/codingFence";
import { getHouseholdSettingValue } from "@/lib/settings";
import * as outside from "@/lib/codingOutside";
import type { PersonRow } from "@/types";

/** The admin's per-person ceiling (lib/codingOutsideAdmin.ts, wired as `outsidePolicyRefusal` in codingOutside.ts) also applies to this level: a person whose ceiling is below
 *  Full access cannot choose it, and lowering the ceiling later drops a running session back to asking at its next ask. Looked up by name so this file stands alone until both
 *  branches are merged; a test sets it directly. */
type PolicyCheck = (personId: string, worker: string, mode: string) => string | null;
let policyOverride: PolicyCheck | null = null;
export function __setFullAccessPolicyForTests(next: PolicyCheck | null): void { policyOverride = next; }
const policyLine = (personId: string, worker: string): string | null => {
  const check = policyOverride ?? ((outside as Record<string, unknown>).outsidePolicyRefusal as PolicyCheck | undefined);
  return check ? check(personId, worker, "full_access") : null;
};

export const FULL_ACCESS_WARNING = "Full access: this agent stops asking before it changes files or runs commands in this session's folder. It cannot leave the folder, and pushes and new websites still ask.";
export const FULL_ACCESS_OFF_LINE = "Full access is turned off for this home. Ask an admin to turn it on in Settings, AI and media, Coding, then try again.";
export const FULL_ACCESS_FENCE_LINE = "Full access is not available on this computer right now. Choose another level, or ask an admin to check Settings, Account, Agent accounts.";
export const FULL_ACCESS_WORKER_LINE = "Full access is for Claude Code and Codex sessions. This session runs on another worker.";
export const FULL_ACCESS_ADULT_LINE = "Only the adult who owns this session can choose Full access.";

/** The admin's household switch: on unless an admin turned it off (an unknown or unset key reads as on, the spec default). */
export const fullAccessSwitchedOn = (): boolean => getHouseholdSettingValue("coding.allow_full_access") !== false;

/** null when this person may choose Full access for a session on this worker now; otherwise the plain line. The one check for the list, the switch and every permit. */
export function fullAccessRefusal(person: PersonRow, worker: string | null | undefined): { code: "not_allowed" | "bad_input"; message: string } | null {
  if (!isOutsideAgentAudience(person)) return { code: "not_allowed", message: FULL_ACCESS_ADULT_LINE };
  if (worker !== "claude-code" && worker !== "codex") return { code: "bad_input", message: FULL_ACCESS_WORKER_LINE };
  if (!fullAccessSwitchedOn()) return { code: "bad_input", message: FULL_ACCESS_OFF_LINE };
  if (hubFenceLine()) return { code: "bad_input", message: FULL_ACCESS_FENCE_LINE };
  const policy = policyLine(person.id, worker);
  return policy ? { code: "bad_input", message: policy } : null;
}
/** Whether the level is listed for this person at all (hidden, not greyed, when the switch is off or the fence is not passing). */
export const fullAccessOffered = (person: PersonRow): boolean => isOutsideAgentAudience(person) && fullAccessSwitchedOn() && hubFenceLine() === null && (policyLine(person.id, "claude-code") === null || policyLine(person.id, "codex") === null);

/** The brake's answer for one ask in a Full access session: inside the folder it is `do`; outside it is never (denied, not asked). */
export function fullAccessBrake(ctx: { personId: string; workspace: string }, request: { effect: string; detail?: { path?: string; command?: string } }): "do" | "never" {
  return fenceRefusalOf(ctx, request) ? "never" : "do";
}
