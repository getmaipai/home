// P2 admin controls for outside coding agents (Claude Code, Codex, the Claude API), per person. One place for what an admin decides:
//  - which outside workers a person may use (`coding.person.outside_workers`; none until an admin turns one on),
//  - the highest permission mode the person may give an outside agent (`coding.person.outside_max_mode`),
//  - how many outside sessions the person may run at once (`coding.person.max_external_sessions`, inside the home cap).
// The checks run on the server at create and at every send. They sit on top of the adult check and the person's own account check, never in place of them.
// The admin sees a yes or no per person and worker, and the level: never prompts, titles or usage (RULES.md 6a).
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { isOwnerOrAdmin } from "@/lib/access";
import { isOutsideAgentAudience } from "@/lib/audience";
import { setValue, writeLayerRow } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { getSettingValueForPerson } from "@/lib/settings";
import type { CodingWorker } from "@/lib/codingTurns";
import { credentialStatus, mayConnectAgents } from "@/lib/codingAccounts";
import { outsideSwitchedOff, removedBeforeRecords } from "@/lib/codingOutsideOffs";

export type OutsideWorker = Exclude<CodingWorker, "local">;
export const OUTSIDE_WORKERS: readonly OutsideWorker[] = ["claude-code", "codex", "claude-api"];
/** Permission modes from the most careful to the widest. `measure_first` is a look-and-measure mode that never writes without asking, so it ranks with `ask`. */
export const MODE_ORDER = ["plan", "ask", "auto_edit", "unattended", "full_access"] as const;
export type OutsideMode = (typeof MODE_ORDER)[number];
export const DEFAULT_OUTSIDE_MAX_MODE: OutsideMode = "auto_edit";

const NAME: Record<OutsideWorker, string> = { "claude-code": "Claude Code", codex: "Codex", "claude-api": "the Claude API" };
const MODE_WORDS: Record<OutsideMode, string> = { plan: "Plan only", ask: "Ask first", auto_edit: "Edit on its own", unattended: "Unattended", full_access: "Full access" };
const isWorker = (value: unknown): value is OutsideWorker => typeof value === "string" && (OUTSIDE_WORKERS as readonly string[]).includes(value);
const isMode = (value: unknown): value is OutsideMode => typeof value === "string" && (MODE_ORDER as readonly string[]).includes(value);
const rank = (mode: string): number => (mode === "measure_first" ? MODE_ORDER.indexOf("ask") : MODE_ORDER.indexOf(mode as OutsideMode));

export interface OutsidePolicy { workers: OutsideWorker[]; maxMode: OutsideMode; maxExternalSessions: number | null }

/** What an admin decided for this person, read fresh each time so a change applies from the next send. A missing or unreadable value reads as the safe one: no workers, the default ceiling, no extra cap. */
export function outsidePolicyFor(personId: string): OutsidePolicy {
  const raw = getSettingValueForPerson(personId, "coding.person.outside_workers");
  const workers = Array.isArray(raw) ? [...new Set(raw.filter(isWorker))] : [];
  const mode = getSettingValueForPerson(personId, "coding.person.outside_max_mode");
  const cap = getSettingValueForPerson(personId, "coding.person.max_external_sessions");
  return { workers, maxMode: isMode(mode) ? mode : DEFAULT_OUTSIDE_MAX_MODE, maxExternalSessions: typeof cap === "number" && Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : null };
}

/** True when an admin turned this outside worker on for the person. The local coder is never gated here. */
export function outsideWorkerAllowed(personId: string, worker: string): boolean {
  if (!isWorker(worker)) return worker === "local";
  return outsidePolicyFor(personId).workers.includes(worker);
}

/** True when `mode` is at or below the person's ceiling. A mode the list does not know is refused (fail closed). */
export function modeWithinCeiling(mode: string, ceiling: string): boolean {
  const a = rank(mode), b = rank(ceiling);
  return a >= 0 && b >= 0 && a <= b;
}

/** Why an outside send or session may not go ahead, in words for the person; null when it may. `mode` is the session's permission mode when known. The local coder always passes. */
export function outsideRefusalLine(personId: string, worker: string, mode?: string | null): string | null {
  if (worker === "local") return null;
  if (!isWorker(worker)) return "That coding agent is not available. Pick another one.";
  const policy = outsidePolicyFor(personId);
  if (!policy.workers.includes(worker)) return `${NAME[worker].replace(/^the /, "The ")} is not turned on for you. Ask the person who manages Home to turn it on.`;
  if (mode && !modeWithinCeiling(mode, policy.maxMode)) return `The person who manages Home limits outside agents to "${MODE_WORDS[policy.maxMode]}" for you. Pick that level or a lower one, or ask them to raise it.`;
  return null;
}

/** The admin overview: yes or no per outside worker for each person, plus the ceiling level and the number cap. No names of sessions, no content, no usage. */
export interface OutsidePersonRow { person_id: string; claude_code: boolean; codex: boolean; claude_api: boolean; max_mode: OutsideMode; max_external_sessions: number | null }
export function outsideOverviewFor(personIds: readonly string[]): OutsidePersonRow[] {
  return personIds.map((id) => {
    const p = outsidePolicyFor(id);
    return { person_id: id, claude_code: p.workers.includes("claude-code"), codex: p.workers.includes("codex"), claude_api: p.workers.includes("claude-api"), max_mode: p.maxMode, max_external_sessions: p.maxExternalSessions };
  });
}

/** PREP-34, owner's word 2027-01-01: permission to use coding is the only gate for a person's own account, so connecting one turns that agent on
 *  for them. An admin can still switch it off afterwards. Callers check permission to use coding first (routes/codingAccounts.ts); the setting is admin-written otherwise. */
export function allowOwnOutsideWorker(personId: string, worker: OutsideWorker): void {
  const me = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!me || !isOutsideAgentAudience(me) || outsideWorkerAllowed(personId, worker)) return;
  // A switch an admin turned off stays off; the person who manages Home connecting their own account is that admin deciding again.
  if (outsideSwitchedOff(personId, worker) && !isOwnerOrAdmin(me)) return;
  const next = [...outsidePolicyFor(personId).workers, worker];
  // An admin's own change goes through the setting gate and its audit trail; anyone else's is the hub recording what connecting did.
  if (isOwnerOrAdmin(me)) setValue(me, `person:${personId}`, "coding.person.outside_workers", next);
  else writeLayerRow(personId, "coding.person.outside_workers", JSON.stringify(next), "self");
}

/** A Claude API key saved while its switch was never set (saved before connecting turned it on) turns it on when Home is next asked. Never a
 *  switch an admin turned off, their own included, and only for someone who may connect an account (adult, coding on, allowed to code). */
export function healSavedKeySwitch(person: PersonRow): void {
  if (outsideWorkerAllowed(person.id, "claude-api") || !mayConnectAgents(person)) return;
  if (!credentialStatus(person).agents.some((a) => a.id === "claude_api" && a.state === "ready")) return;
  if (outsideSwitchedOff(person.id, "claude-api") || removedBeforeRecords("claude-api")) return;
  allowOwnOutsideWorker(person.id, "claude-api");
}
