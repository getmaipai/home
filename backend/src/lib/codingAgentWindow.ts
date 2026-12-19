// T5: the agent's own terminal interface. Home writes the agent's config (with a key of its own for this window) into the sandbox through the Stack
// before the page attaches, and takes the key and the config away when the window ends. One driver: while it is open, Chat cannot send.
import { getSessionRow } from "@/lib/codingSessions";
import { piModelsJson } from "@/lib/codingPi";
import { codingWindow } from "@/lib/codingContext";
import { agentContextTokens, AGENT_MAX_OUTPUT_TOKENS } from "@/lib/codingAgentDefaults";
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

// A page can open twice in a row (a remount, a second tab): each opening has its own number, only the newest may take the
// config away, and one session's opens and closes run one after another so an older DELETE never lands on a newer config.
const latest = new Map<string, number>();
const queue = new Map<string, Promise<unknown>>();
let opened = 0;
function inTurn<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  const next = (queue.get(sessionId) ?? Promise.resolve()).then(work, work);
  const tail = next.catch(() => undefined).then(() => { if (queue.get(sessionId) === tail) queue.delete(sessionId); });
  queue.set(sessionId, tail);
  return next;
}

/** Readies the window and gives the number that closes it, or says why not (a reason for the socket, never a secret). The sandbox is already running. */
export async function openAgentWindow(person: PersonRow, sessionId: string, deps: AgentWindowDeps = realDeps): Promise<number | "agent_busy" | "not_ready"> {
  const row = getSessionRow(person.id, sessionId);
  if (!row) return "not_ready";
  if (activeTurnOf(sessionId)) return "agent_busy";
  const mine = ++opened;
  latest.set(sessionId, mine);
  setAgentInTerminal(sessionId, true); // held from here, so no turn can start while the config is being written
  return inTurn(sessionId, async () => {
    try {
      const gatewayUrl = await deps.gateway();
      const tier = (row.tier ?? "standard") as "standard" | "boost" | "max";
      const key = gatewayUrl ? deps.key({ personId: person.id, sessionId, tier }) : null;
      // Nothing is granted ahead: the interface asks the person for each edit and command, and plan mode denies them.
      const status = gatewayUrl && key ? await deps.call("POST", path(sessionId), { mode: row.mode, config: piModelsJson({ gatewayUrl, key, tier, contextTokens: agentContextTokens(await codingWindow().catch(() => null)), maxTokens: AGENT_MAX_OUTPUT_TOKENS }) }) : 0;
      if (status >= 200 && status < 300) return mine;
    } catch { /* the reason is the same plain one */ }
    await takeAway(sessionId, mine, deps);
    return "not_ready" as const;
  });
}

/** Ends the window's key at once, then the config in the sandbox. A stale number (a newer window is open) does nothing. */
export function closeAgentWindow(sessionId: string, window: number, deps: AgentWindowDeps = realDeps): Promise<void> {
  return inTurn(sessionId, () => takeAway(sessionId, window, deps));
}

async function takeAway(sessionId: string, window: number, deps: AgentWindowDeps): Promise<void> {
  if (latest.get(sessionId) !== window || !agentInTerminal(sessionId)) return;
  setAgentInTerminal(sessionId, false);
  latest.delete(sessionId);
  deps.revoke(sessionId);
  await deps.call("DELETE", path(sessionId)).catch(() => 0);
  deps.release();
}
