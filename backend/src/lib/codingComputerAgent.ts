// The CodingAgent of a session on a paired computer: the same driver, floors and brake as a hub session (lib/codingOpencode.ts), with each agent
// round sent over the computer's channel instead of run in a hub sandbox. The computer's own helper enforces its sandbox and folder list.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { channelOf, computerOfEnvironment, type Channel } from "@/lib/codingComputers";
import { createOpenCodeAgent, type RunRound } from "@/lib/codingOpencode";
import { CodingTurnError, type CodingAgent } from "@/lib/codingTurns";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { Tier } from "@/lib/tiers";

const REFUSALS = ["folder_not_allowed", "sandbox_missing", "sandbox_leaks", "stopped", "update_pending", "agent_unverified"] as const;
type Refusal = (typeof REFUSALS)[number];

const sessionRow = (id: string) => db.select().from(codingSessions).where(eq(codingSessions.id, id)).get();
function channelFor(sessionId: string): Channel | null {
  const row = sessionRow(sessionId);
  const computer = row && computerOfEnvironment(row.environmentId);
  return computer && !computer.revokedAt && computer.personId === row.personId ? channelOf(computer.id) : null;
}

const runRound: RunRound = ({ sessionId, message, continued, config, signal, onLine }) => new Promise((resolve, reject) => {
  const channel = channelFor(sessionId);
  const folder = sessionRow(sessionId)?.computerFolder;
  if (!channel) return reject(new CodingTurnError("computer_offline"));
  if (!folder || !channel.folders.includes(folder)) return reject(new CodingTurnError("folder_not_allowed"));
  if (signal.aborted) return resolve({ exit: null, stderrTail: "" });
  const end = (): void => { channel.runs.delete(sessionId); signal.removeEventListener("abort", onAbort); };
  const onAbort = (): void => { end(); channel.send({ t: "stop", session_id: sessionId }); resolve({ exit: null, stderrTail: "" }); };
  channel.runs.set(sessionId, (reply) => {
    if (reply.t === "event") return onLine(reply.line);
    end();
    if (reply.t === "done") return resolve({ exit: reply.exit, stderrTail: "" });
    if (reply.t === "offline") return reject(new CodingTurnError("computer_offline"));
    reject(new CodingTurnError((REFUSALS as readonly string[]).includes(reply.reason) ? reply.reason as Refusal : "agent_exit"));
  });
  signal.addEventListener("abort", onAbort, { once: true });
  channel.send({ t: "run", session_id: sessionId, folder, message, continue: continued, config });
});

export function createComputerCodingAgent(sessionKey: (input: { personId: string; sessionId: string; tier: Tier }) => Promise<string | null>): CodingAgent {
  const agent = createOpenCodeAgent({ runRound, sessionKey, canMintKeys: () => true, gatewayUrl: (sessionId) => (sessionId ? channelFor(sessionId)?.gatewayUrl ?? null : null) });
  return {
    ...agent,
    ready: (sessionId) => {
      if (getHouseholdSettingValue("coding.api.enabled") === false) return "A paired computer needs the coding API, which is turned off. Ask an admin to turn it on in Settings, Coding.";
      const channel = sessionId ? channelFor(sessionId) : null;
      if (!channel) return "That computer is not connected. Wake it, check its MaiPai helper is running, then send again.";
      if (!channel.folders.includes(sessionRow(sessionId!)?.computerFolder ?? "")) return "That folder is no longer allowed on the computer. Add it in the helper's window there, or start a new session.";
      return null;
    },
  };
}
