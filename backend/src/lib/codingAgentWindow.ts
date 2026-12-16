// T5: the agent's own terminal interface. Home writes the agent's config (with a key of its own for this window) into the sandbox through the Stack
// before the page attaches, and takes the key and the config away when the window ends. One driver: while it is open, Chat cannot send.
import { getSessionRow } from "@/lib/codingSessions";
import { openCodeConfig } from "@/lib/codingOpencode";
import { agentInTerminal, setAgentInTerminal } from "@/lib/codingDriver";
import { activeTurnOf } from "@/lib/codingTurns";
import { mintSessionKeyFor, sandboxGatewayUrl } from "@/lib/codingRuntime";
import { ensureSandboxListener, stopSandboxListener } from "@/lib/codingSandboxListener";
import { revokeSessionKeys } from "@/lib/apiKeys";
import { getStackClient } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

export interface AgentWindowDeps {
  gateway: () => Promise<string | null>;
  key: (input: { personId: string; sessionId: string; tier: "standard" | "boost" | "max" }) => string | null;
  revoke: (sessionId: string) => void;
  call: (method: "POST" | "DELETE", path: string, body?: unknown) => Promise<number>;
  release: () => void;
}
const realDeps: AgentWindowDeps = {
  gateway: async () => ((await ensureSandboxListener()) ? sandboxGatewayUrl() : null),
  key: mintSessionKeyFor,
  revoke: (sessionId) => { revokeSessionKeys(sessionId); },
  call: async (method, path, body) => {
    const client = getStackClient();
    if (!client.sandboxCall) return 501;
    const res = await client.sandboxCall(method, path, body);
    await res.body?.cancel().catch(() => undefined);
    return res.status;
  },
  release: () => { stopSandboxListener(); },
};
const path = (sessionId: string) => `/stack/v1/sandboxes/${encodeURIComponent(sessionId)}/agent-window`;

/** "person" while the window is open, "agent" while a turn runs, else "none". */
export const driverOf = (sessionId: string): "agent" | "person" | "none" => (agentInTerminal(sessionId) ? "person" : activeTurnOf(sessionId) ? "agent" : "none");

/** Readies the window, or says why not (a reason for the socket, never a secret). The sandbox is already running. */
export async function openAgentWindow(person: PersonRow, sessionId: string, deps: AgentWindowDeps = realDeps): Promise<"ok" | "agent_busy" | "not_ready"> {
  const row = getSessionRow(person.id, sessionId);
  if (!row) return "not_ready";
  if (activeTurnOf(sessionId)) return "agent_busy";
  setAgentInTerminal(sessionId, true); // held from here, so no turn can start while the config is being written
  try {
    const gatewayUrl = await deps.gateway();
    const tier = (row.tier ?? "standard") as "standard" | "boost" | "max";
    const key = gatewayUrl ? deps.key({ personId: person.id, sessionId, tier }) : null;
    // Nothing is granted ahead: the interface asks the person for each edit and command, and plan mode denies them.
    const status = gatewayUrl && key ? await deps.call("POST", path(sessionId), { config: openCodeConfig({ gatewayUrl, key, tier, allowEdit: false, allowBash: false, readOnly: row.mode === "plan" }) }) : 0;
    if (status >= 200 && status < 300) return "ok";
  } catch { /* the reason is the same plain one */ }
  await closeAgentWindow(sessionId, deps);
  return "not_ready";
}

/** Ends the window's key at once, then the config in the sandbox. Safe to call twice. */
export async function closeAgentWindow(sessionId: string, deps: AgentWindowDeps = realDeps): Promise<void> {
  if (!agentInTerminal(sessionId)) return;
  setAgentInTerminal(sessionId, false);
  deps.revoke(sessionId);
  await deps.call("DELETE", path(sessionId)).catch(() => 0);
  deps.release();
}
