// P2-T3 architect conditions for outside coding agents. One place for what the person is told, so the picker and the session view say the same words.
import type { CodingWorker } from "@/lib/codingTurns";

const PROVIDER: Record<Exclude<CodingWorker, "local">, string> = { "claude-code": "Anthropic", "claude-api": "Anthropic", codex: "OpenAI" };

/** The plain notice shown before the first send on an outside agent; null for the local coder (nothing leaves the home). */
export function outsideNoticeFor(worker: CodingWorker | string | null | undefined): string | null {
  if (!worker || worker === "local") return null;
  const provider = PROVIDER[worker as Exclude<CodingWorker, "local">];
  return provider ? `Your prompts and workspace text go to ${provider} while this agent works. Nothing from your companion's memory is sent unless you choose Send to agent.` : null;
}

/** Whether this person has set up their own account for this outside worker (a login on this computer or their own key). Wired to the credentials center (lib/codingAccounts.ts) at startup. */
export type OutsideCredentialCheck = (personId: string, worker: CodingWorker) => boolean;
let credentialCheck: OutsideCredentialCheck | null = null;
export function setOutsideCredentialCheck(next: OutsideCredentialCheck | null): void { credentialCheck = next; }
/** Off by default: with no credential source wired, no outside worker is allowed for anyone. */
export const outsideCredentialReady = (personId: string, worker: CodingWorker): boolean => (credentialCheck ? credentialCheck(personId, worker) : false);
const NAME: Record<Exclude<CodingWorker, "local">, string> = { "claude-code": "Claude Code", codex: "Codex", "claude-api": "the Claude API" };
export const outsideSetupLine = (worker: CodingWorker): string => `Set up ${NAME[worker as Exclude<CodingWorker, "local">] ?? "this agent"} in Settings, Accounts first. Nothing is sent to it until you do.`;
