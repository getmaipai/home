// CODE-AGENT-01 (slice three): wires the real pieces at startup: the Stack's sandbox, and the Pi driver. Until the gateway address for
// sandboxes and a session key exist the agent reports "not ready", so a message is refused with a plain line and no sandbox is started.
import { createStackSandbox } from "@/lib/codingSandbox";
import { homeMcpOffered } from "@/lib/codingHomeMcp";
import { homeToolForTurns, sweepHomeToolSockets } from "@/lib/codingHomeToolSocket";
import { endLeftoverRuns, oweLeftoverStops } from "@/lib/codingLocalOrphan";
import { createReplayAgent, markReplayServing } from "@/lib/codingReplay";
import { createPiAgent } from "@/lib/codingPi";
import { createClaudeApiAgent } from "@/lib/codingClaudeApi";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { createCodexHooks, codexChoiceOf, codexInstalledVersion } from "@/lib/codingAcpCodex";
import { forgetLoginState, recordLimits } from "@/lib/codingAccounts";
import { claudeCodeHooks } from "@/lib/codingWorkers/claudeCode";
import { ACP_WORKERS, acpRoot, createAcpAgent } from "@/lib/codingAcp";
import { accountsCredentialCheck, codexLimitsPayload, primeOutsideLogins } from "@/lib/codingOutsideCredentials";
import { setOutsideCredentialCheck, setOutsideFenceCheck, setOutsidePolicyCheck } from "@/lib/codingOutside";
import { createFence, setHubFence } from "@/lib/codingFence";
import { outsideRefusalLine } from "@/lib/codingOutsideAdmin";
import { codingWorkspace } from "@/lib/codingShare";
import { isOutsideAgentAudience } from "@/lib/audience";
import { codingSessions } from "@/db/schema";
import { setCodingRuntime, startCodingWatchdog, watchCodingKillSwitch } from "@/lib/codingTurns";
import { notifyExpiringWorkspaces, settleSessionsAtStartup, workerChoiceOf } from "@/lib/codingSessions";
import { ensureSandboxListener, stopSandboxListener } from "@/lib/codingSandboxListener";
import { getStackClient } from "@/lib/stackEngine";
import { createSessionKey } from "@/lib/apiKeys";
import { messageBudgetMs } from "@/lib/codingTurns";
import { DEFAULT_SANDBOX_GATEWAY_HOST, sandboxGatewayUrl } from "@/lib/codingGatewayAddress";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";

/** Where Claude Code's own limit readings go: the accounts store the sidebar's usage bars read. Codex's arrive through its hooks. */
export function acpLimitsSink(worker: string): ((personId: string, limits: { window: string; used_percent: number; resets_at?: string }[]) => void) | undefined {
  if (worker !== "claude-code") return undefined;
  return (personId, limits) => {
    const who = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
    if (!who) return;
    const rate_limits = Object.fromEntries(limits.map((l) => [l.window, { used_percentage: l.used_percent, resets_at: l.resets_at ? Date.parse(l.resets_at) / 1000 : undefined }]));
    recordLimits(who, "claude_code", { rate_limits });
  };
}

export { DEFAULT_SANDBOX_GATEWAY_HOST, sandboxGatewayUrl };
const gatewayUrl = (): string | null => sandboxGatewayUrl();

/** A turn's key: the turn's wall-clock budget plus ten minutes, minted for the session's owner, never stored anywhere but the key table (hashed). */
export function mintSessionKeyFor(input: { personId: string; sessionId: string; tier?: "standard" | "boost" | "max" }): string | null {
  const person = db.select().from(people).where(eq(people.id, input.personId)).get() as PersonRow | undefined;
  if (!person) return null;
  try { return createSessionKey(person, input.sessionId, messageBudgetMs(person) + 10 * 60_000, input.tier ?? "standard"); } catch { return null; }
}

export function startCodingRuntime(): void {
  oweLeftoverStops(); // written down before the settle moves the busy sessions to idle
  settleSessionsAtStartup();
  startCodingWatchdog();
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
  // Claude Code and Codex run through one ACP client; an adult check stands before every turn (a child or teen never reaches an outside agent).
  const fence = createFence({ acpRoot });
  setHubFence(fence);
  setOutsideFenceCheck(() => fence.unavailable());
  const agents = Object.fromEntries(ACP_WORKERS.map((worker) => [worker, createAcpAgent({
    worker, fence,
    // Home's one tool for an outside agent (start a local helper), on one owner-only socket per turn; offered to Claude Code and Codex only.
    ...(homeMcpOffered(worker) ? { homeTool: homeToolForTurns() } : {}),
    ...(worker === "codex" ? { hooks: createCodexHooks({ fenced: () => true, installedVersion: codexInstalledVersion, onLimits: (personId, limits) => { const who = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined; if (who) recordLimits(who, "codex", codexLimitsPayload(limits)); } }), choices: ({ personId, sessionId }: { personId: string; sessionId: string }) => { const e = codexChoiceOf(personId, sessionId).effort; return e ? { effort: e } : {}; } } : {}),
    ...(worker === "claude-code" ? { hooks: claudeCodeHooks({ modelOf: (sessionId) => workerChoiceOf(sessionId).model_id, modeOf: (sessionId) => db.select({ mode: codingSessions.mode }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.mode ?? "ask" }), choices: ({ sessionId }: { personId: string; sessionId: string }) => { const e = workerChoiceOf(sessionId).effort; return e ? { effort: e } : {}; } } : {}),
    ...(acpLimitsSink(worker) ? { onLimits: acpLimitsSink(worker) } : {}),
    onLoginLost: (personId: string) => forgetLoginState(personId, worker === "codex" ? "codex" : "claude_code"),
    workspaceOf: ({ personId, sessionId }) => codingWorkspace(personId, sessionId),
    personOf: (sessionId) => (db.select({ personId: codingSessions.personId }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.personId ?? null),
    mayUseOutside: (personId) => { const who = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined; return !!who && isOutsideAgentAudience(who); },
  })]));
  // D3: the Claude API is the same Pi in the same sandbox, answered by Anthropic through Home's own door (routes/codeAnthropic.ts).
  agents["claude-api"] = createClaudeApiAgent({ sandbox, gatewayUrl, canMintKeys: () => true, sessionKey: async (who) => mintSessionKeyFor(who) });
  // Outside agents are off until a person sets up their own account in the credentials center (Settings, Accounts); checked at every send.
  setOutsideCredentialCheck(accountsCredentialCheck);
  void primeOutsideLogins().catch(() => undefined);
  // And only for the workers an admin turned on for that person, up to the person's permission ceiling (per person, checked at create and at every send).
  setOutsidePolicyCheck(outsideRefusalLine);
  setCodingRuntime({ agent, computerAgent, agents, sandbox, gateway: { ensure: ensureSandboxListener, release: stopSandboxListener } });
  void endLeftoverRuns(sandbox);
  try { sweepHomeToolSockets(); } catch { /* a leftover socket is an empty file in a folder only Home can enter */ }
  watchCodingKillSwitch();
}
