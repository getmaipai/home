// P2-T3 architect conditions for outside coding agents. One place for what the person is told, so the picker and the session view say the same words.
import type { CodingWorker } from "@/lib/codingTurns";

const PROVIDER: Record<Exclude<CodingWorker, "local">, string> = { "claude-code": "Anthropic", "claude-api": "Anthropic", codex: "OpenAI" };

/** The provider an outside agent talks to (Anthropic, OpenAI); null for the local coder. */
export const outsideProviderOf = (worker: CodingWorker | string | null | undefined): string | null => (worker && worker !== "local" ? PROVIDER[worker as Exclude<CodingWorker, "local">] ?? null : null);

/** The plain notice shown before the first send on an outside agent; null for the local coder (nothing leaves the home). */
export function outsideNoticeFor(worker: CodingWorker | string | null | undefined): string | null {
  if (!worker || worker === "local") return null;
  const provider = PROVIDER[worker as Exclude<CodingWorker, "local">];
  return provider ? `Your prompts and folder contents go to ${provider} while this agent works. Nothing from your companion's memory is sent unless you choose Send to agent.` : null;
}

/** Whether this person has set up their own account for this outside worker (a login on this computer or their own key). Wired to the credentials center (lib/codingAccounts.ts) at startup. */
export type OutsideCredentialCheck = (personId: string, worker: CodingWorker) => boolean;
let credentialCheck: OutsideCredentialCheck | null = null;
export function setOutsideCredentialCheck(next: OutsideCredentialCheck | null): void { credentialCheck = next; }
/** P2-GAPB: the file and network fence outside agents run inside. When it cannot run, Claude Code and Codex are neither offered nor started; the line is what the person reads. */
let fenceCheck: (() => string | null) | null = null;
/** P2-GAPB: the ask-layer check that a file read, file write or command stays inside the session's own folder; a plain line when it does not, otherwise null. */
export { fenceRefusalOf as outsideFenceRefusal } from "@/lib/codingFence";
export function setOutsideFenceCheck(next: (() => string | null) | null): void { fenceCheck = next; }
const fenceLine = (worker: CodingWorker): string | null => (fenceCheck && (worker === "claude-code" || worker === "codex") ? fenceCheck() : null);
/** The fence's plain reason when this worker cannot run here, else null. */
export const outsideFenceLine = (worker: CodingWorker): string | null => fenceLine(worker);
/** Off by default: with no credential source wired, no outside worker is allowed for anyone. */
export const outsideCredentialReady = (personId: string, worker: CodingWorker): boolean => (fenceLine(worker) ? false : credentialCheck ? credentialCheck(personId, worker) : false);
/** What an admin decided for this person (lib/codingOutsideAdmin.ts): null when the worker is turned on and `mode` is at or under the person's ceiling, else the plain line to show. Wired with the credential check at startup; with none wired no admin policy applies (tests that stand in for the credentials center). */
export type OutsidePolicyCheck = (personId: string, worker: CodingWorker, mode?: string | null) => string | null;
let policyCheck: OutsidePolicyCheck | null = null;
export function setOutsidePolicyCheck(next: OutsidePolicyCheck | null): void { policyCheck = next; }
export const outsidePolicyRefusal = (personId: string, worker: CodingWorker, mode?: string | null): string | null => (worker === "local" || !policyCheck ? null : policyCheck(personId, worker, mode));
const NAME: Record<Exclude<CodingWorker, "local">, string> = { "claude-code": "Claude Code", codex: "Codex", "claude-api": "the Claude API" };
export const outsideSetupLine = (worker: CodingWorker): string => fenceLine(worker) ?? `Not connected. Set up ${NAME[worker as Exclude<CodingWorker, "local">] ?? "this agent"} in Settings, Account, Agent accounts: connect your own account first. Nothing is sent to it until you do.`;

/** The adapter's last context-window reading for a session (`usage_update {used, size}`): memory only, shown as the context meter. */
const meters = new Map<string, { used: number; size: number }>();
export function recordContextMeter(sessionId: string, meter: { used: number; size: number }): void { meters.set(sessionId, meter); }
export const contextMeterOf = (sessionId: string): { used: number; size: number } | null => meters.get(sessionId) ?? null;
/** The models and effort settings an adapter offered for a session, as read from `session/new` or `session/load`. */
export interface AcpChoices { models: { id: string; name: string }[]; efforts: { id: string; values: string[] }[] }
const choices = new Map<string, AcpChoices>();
export function recordAcpChoices(sessionId: string, value: AcpChoices): void { choices.set(sessionId, value); }
export const acpChoicesOf = (sessionId: string): AcpChoices | null => choices.get(sessionId) ?? null;
export function __resetOutsideForTests(): void { meters.clear(); choices.clear(); credentialCheck = null; fenceCheck = null; policyCheck = null; }
