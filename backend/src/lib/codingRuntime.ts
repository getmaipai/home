// CODE-AGENT-01 (slice three): wires the real pieces at startup: the Stack's sandbox, and the OpenCode driver. Until the gateway address for
// sandboxes and a session key exist the agent reports "not ready", so a message is refused with a plain line and no sandbox is started.
import { createStackSandbox } from "@/lib/codingSandbox";
import { createOpenCodeAgent } from "@/lib/codingOpencode";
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
  settleSessionsAtStartup();
  const sweep = (): void => { try { notifyExpiringWorkspaces(); } catch { /* a courtesy sweep never stops startup */ } };
  sweep();
  setInterval(sweep, 60 * 60 * 1000).unref();
  const sandbox = createStackSandbox(() => getStackClient());
  const agent = createOpenCodeAgent({ sandbox, gatewayUrl, canMintKeys: () => true, sessionKey: async (who) => mintSessionKeyFor(who) });
  const computerAgent = createComputerCodingAgent(async (who) => mintSessionKeyFor(who));
  setCodingRuntime({ agent, computerAgent, sandbox, gateway: { ensure: ensureSandboxListener, release: stopSandboxListener } });
  watchCodingKillSwitch();
}
