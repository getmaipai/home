// P2-T3 architect conditions for outside coding agents. One place for what the person is told, so the picker and the session view say the same words.
import type { CodingWorker } from "@/lib/codingTurns";

const PROVIDER: Record<Exclude<CodingWorker, "local">, string> = { "claude-code": "Anthropic", "claude-api": "Anthropic", codex: "OpenAI" };

/** The plain notice shown before the first send on an outside agent; null for the local coder (nothing leaves the home). */
export function outsideNoticeFor(worker: CodingWorker | string | null | undefined): string | null {
  if (!worker || worker === "local") return null;
  const provider = PROVIDER[worker as Exclude<CodingWorker, "local">];
  return provider ? `Your prompts and workspace text go to ${provider} while this agent works. Nothing from your companion's memory is sent unless you choose Send to agent.` : null;
}
