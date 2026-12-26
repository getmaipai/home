// CODE-AGENT-01 (slice three): wires the real pieces at startup: the Stack's sandbox, and the Pi driver. Until the gateway address for
// sandboxes and a session key exist the agent reports "not ready", so a message is refused with a plain line and no sandbox is started.
import { createStackSandbox } from "@/lib/codingSandbox";
import { busySessionIdsAtStartup, endLeftoverRuns } from "@/lib/codingLocalOrphan";
import { createReplayAgent, markReplayServing } from "@/lib/codingReplay";
import { createPiAgent } from "@/lib/codingPi";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { setCodingRuntime, watchCodingKillSwitch } from "@/lib/codingTurns";
import { notifyExpiringWorkspaces, settleSessionsAtStartup } from "@/lib/codingSessions";
import { ensureSandboxListener, stopSandboxListener } from "@/lib/codingSandboxListener";
import { getStackClient } from "@/lib/stackEngine";
import { createSessionKey } from "@/lib/apiKeys";
import { messageBudgetMs } from "@/lib/codingTurns";
import { DEFAULT_SANDBOX_GATEWAY_HOST, sandboxGatewayUrl } from "@/lib/codingGatewayAddress";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";

export { DEFAULT_SANDBOX_GATEWAY_HOST, sandboxGatewayUrl };
const gatewayUrl = (): string | null => sandboxGatewayUrl();

/** A turn's key: the turn's wall-clock budget plus ten minutes, minted for the session's owner, never stored anywhere but the key table (hashed). */
export function mintSessionKeyFor(input: { personId: string; sessionId: string; tier?: "standard" | "boost" | "max" }): string | null {
  const person = db.select().from(people).where(eq(people.id, input.personId)).get() as PersonRow | undefined;
  if (!person) return null;
  try { return createSessionKey(person, input.sessionId, messageBudgetMs(person) + 10 * 60_000, input.tier ?? "standard"); } catch { return null; }
}

export function startCodingRuntime(): void {
  const leftover = busySessionIdsAtStartup(); // read before the settle moves them to idle
  settleSessionsAtStartup();
  const sweep = (): void => { try { notifyExpiringWorkspaces(); } catch { /* a courtesy sweep never stops startup */ } };
  sweep();
  setInterval(sweep, 60 * 60 * 1000).unref();
  // The dev workbench (MAIPAI_WORKBENCH=1) has no engine: a replay agent plays a fixed script so the Code screens can be previewed.
  if (process.env.MAIPAI_WORKBENCH === "1") {
    const replay = createReplayAgent();
    markReplayServing();
    setCodingRuntime({ agent: replay, computerAgent: replay, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    watchCodingKillSwitch();
    return;
  }
  const sandbox = createStackSandbox(() => getStackClient());
  const agent = createPiAgent({ sandbox, gatewayUrl, canMintKeys: () => true, sessionKey: async (who) => mintSessionKeyFor(who) });
  const computerAgent = createComputerCodingAgent(async (who) => mintSessionKeyFor(who));
  setCodingRuntime({ agent, computerAgent, sandbox, gateway: { ensure: ensureSandboxListener, release: stopSandboxListener } });
  void endLeftoverRuns(sandbox, leftover);
  watchCodingKillSwitch();
}
