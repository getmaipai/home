// The door between a running agent round and the approval card: the agent's extension holds its call and asks over the coding gateway with the session's own
// key (routes/codeGateway.ts), so an answer lets that very call through instead of ending the round and running it again. A round that ends closes its asks.
import { z } from "zod";
import { ApprovalChange } from "@/lib/codingApprovalChange";

export const AgentAsk = z.object({
  id: z.string().min(1).max(200),
  tool: z.enum(["bash", "write", "edit"]),
  command: z.string().max(100_000).optional(),
  path: z.string().max(4096).optional(),
  change: ApprovalChange.optional(),
}).strict().refine((a) => (a.tool === "bash" ? a.command !== undefined : a.path !== undefined));
export type AgentAsk = z.infer<typeof AgentAsk>;
export type AgentAnswer = { answer: "allow" | "deny"; instead?: string };
type Decide = (ask: AgentAsk, signal: AbortSignal) => Promise<AgentAnswer>;

/** One reply is held this long, then the agent asks again. Under Bun's default idle timeout of 10 s on the main listener. */
const HOLD_MS = 8_000;
interface Round { decide: Decide; over: AbortController; asks: Map<string, Promise<AgentAnswer>> }
const rounds = new Map<string, Round>();

/** Opens the door for one round of one session; the returned function closes it and denies whatever is still waiting. */
export function openAskRound(sessionId: string, decide: Decide): () => void {
  const round: Round = { decide, over: new AbortController(), asks: new Map() };
  rounds.set(sessionId, round);
  return () => { round.over.abort(); if (rounds.get(sessionId) === round) rounds.delete(sessionId); };
}

/** Null when no round of this session is running. The same call asked again waits for the same answer, so a lost reply costs nothing. */
export async function askRound(sessionId: string, ask: AgentAsk): Promise<({ state: "answered" } & AgentAnswer) | { state: "pending" } | null> {
  const round = rounds.get(sessionId);
  if (!round) return null;
  // The id alone is not enough: an engine that numbers calls per reply reuses it for a different call.
  const key = JSON.stringify([ask.id, ask.tool, ask.command, ask.path, ask.change]);
  let held = round.asks.get(key);
  if (!held) {
    held = round.decide(ask, round.over.signal).catch((): AgentAnswer => ({ answer: "deny" }));
    round.asks.set(key, held);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = await Promise.race([held, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), HOLD_MS); })]);
  clearTimeout(timer);
  return answer ? { state: "answered", ...answer } : { state: "pending" };
}
