// The CodingAgent of a session on a paired computer: the same Pi driver, floors and brake as a hub session (lib/codingPi.ts), with each agent
// round sent over the computer's channel instead of run in a hub sandbox. The computer's own helper enforces its sandbox and folder list.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { denyPendingFor, type CodingHost, type PermissionAnswer, type PermissionRequest } from "@/lib/codingBridge";
import { channelOf, computerOfEnvironment, type Channel } from "@/lib/codingComputers";
import { accessFor } from "@/lib/computerAccess";
import { recordComputerAudit, type AuditKind } from "@/lib/computerAudit";
import { classDir, dataDir, repoRoot } from "@/lib/paths";
import { createPiAgent, type PiExec } from "@/lib/codingPi";
import { afterTurn, beforeTurn } from "@/lib/codingComputerHistory";
import { newCodingCheckpointId } from "@/lib/id";
import type { ExecChunk } from "@/lib/codingSandbox";
import { CodingTurnError, type CodingAgent } from "@/lib/codingTurns";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { Tier } from "@/lib/tiers";

const REFUSALS = ["folder_not_allowed", "sandbox_missing", "sandbox_leaks", "stopped", "update_pending", "agent_unverified", "no_access", "over_ceiling", "hub_data_refused", "agent_config"] as const;
type Refusal = (typeof REFUSALS)[number];

const sessionRow = (id: string) => db.select().from(codingSessions).where(eq(codingSessions.id, id)).get();
/** The computer, its open channel and what the session's person may do there now; null channel or access when either is gone. */
function reach(sessionId: string) {
  const row = sessionRow(sessionId);
  const computer = row && computerOfEnvironment(row.environmentId);
  const access = computer && !computer.revokedAt ? accessFor(row.personId, computer) : null;
  const folder = row?.computerFolder ?? "";
  const folderOk = !!access && (access.level === "machine" && !folder ? true : access.folders.includes(folder));
  return { computer, access, folder, folderOk, channel: computer && !computer.revokedAt ? channelOf(computer.id) : null };
}
const channelFor = (sessionId: string): Channel | null => { const { channel, access } = reach(sessionId); return access ? channel : null; };

/** Called on every message and on the channel's timer: a run whose person lost the grant, the folder or their admission ends here. */
export function endRunsWithoutAccess(channel: Channel): void {
  for (const [sessionId, reply] of [...channel.runs]) {
    if (reach(sessionId).folderOk) continue;
    channel.send({ t: "stop", session_id: sessionId });
    // Its open cards are void.
    denyPendingFor(sessionId);
    reply({ t: "refused", reason: "no_access" });
  }
}

/** The computer says a command finished. Only that it did: its text is what was asked. */
function ranCommand(line: string): boolean {
  try {
    const event = JSON.parse(line) as { type?: unknown; toolName?: unknown; isError?: unknown };
    return event.type === "tool_execution_end" && event.toolName === "bash" && event.isError !== true;
  } catch { return false; }
}

/** The hub's own temp folders for Pi's settings and history: the helper keeps its own, so these never leave the hub. */
const HUB_ONLY_ENV = new Set(["PI_CODING_AGENT_DIR", "PI_SESSION_DIR"]);
/** The helper speaks the Pi frames from this protocol on; an older helper still runs the retired agent. */
export const PI_PROTOCOL = 2;

/** One Pi round on the computer: a `run` frame out, the agent's JSON lines and its exit back. Pi has no way to ask mid-run: a blocked tool result
 * ends the round and the shared Pi loop (lib/codingPi.ts) asks the person, then runs the next round with that one grant. */
const computerExec: PiExec = ({ sessionId, env, message, continued, signal }) => {
  const queue: Array<ExecChunk | Error> = []; let wake: (() => void) | null = null;
  const push = (item: ExecChunk | Error): void => { queue.push(item); wake?.(); };
  const { computer, channel, access, folder, folderOk } = reach(sessionId);
  const note = (kind: AuditKind): void => { if (computer && access) recordComputerAudit({ computerId: computer.id, personId: sessionRow(sessionId)!.personId, sessionId, kind, level: access.level }); };
  return (async function* () {
    if (!access) throw new CodingTurnError("no_access");
    if (!channel) throw new CodingTurnError("computer_offline");
    if (!folderOk || (folder && !channel.folders.includes(folder))) throw new CodingTurnError("folder_not_allowed");
    if (signal.aborted) { yield { exit: 1 }; return; }
    let over = false;
    const end = (): void => { over = true; channel.runs.delete(sessionId); signal.removeEventListener("abort", onAbort); };
    const onAbort = (): void => { end(); note("stopped"); channel.send({ t: "stop", session_id: sessionId }); push({ exit: 1 }); };
    channel.runs.set(sessionId, (reply) => {
      if (reply.t === "event") { if (ranCommand(reply.line)) note("ran"); return push({ stream: "stdout", text: `${reply.line}\n` }); }
      end();
      if (reply.t === "done") { note("exit"); return push({ exit: reply.exit }); }
      if (reply.t === "offline") return push(new CodingTurnError("computer_offline"));
      push(new CodingTurnError((REFUSALS as readonly string[]).includes(reply.reason) ? reply.reason as Refusal : "agent_exit"));
    });
    signal.addEventListener("abort", onAbort, { once: true });
    const guard = computer!.hubHost && !access.hubData ? { protected: hubFolders() } : {};
    note("started");
    channel.send({ t: "run", engine: "pi", protocol: PI_PROTOCOL, session_id: sessionId, folder, level: access.level, hub_data: access.hubData, ...guard, message, continue: continued, env: Object.fromEntries(Object.entries(env).filter(([key]) => !HUB_ONLY_ENV.has(key))) });
    try {
      for (;;) {
        const item = queue.shift();
        if (!item) { await new Promise<void>((resolve) => { wake = resolve; }); wake = null; continue; }
        if (item instanceof Error) throw item;
        yield item;
        if ("exit" in item) return;
      }
    } finally {
      // The consumer left before the computer said it was over (a throw while mapping, say): the round on the computer must not keep running.
      if (!over) { end(); note("stopped"); channel.send({ t: "stop", session_id: sessionId }); }
    }
  })();
};

/** Where Home is installed and keeps its data, as this hub knows them. */
const hubFolders = (): string[] => [...new Set([repoRoot, dataDir, classDir("backups"), classDir("received-backups")])];

export function createComputerCodingAgent(sessionKey: (input: { personId: string; sessionId: string; tier: Tier }) => Promise<string | null>): CodingAgent {
  const agent = createPiAgent({ exec: computerExec, sessionKey, canMintKeys: () => true, gatewayUrl: (sessionId) => (sessionId ? channelFor(sessionId)?.gatewayUrl ?? null : null) });
  return {
    ...agent,
    /** The same Pi loop as in the sandbox, with this computer's grant deciding every ask: read again for each one, written to the audit, a yes counted only while the person may still work here. */
    runTurn: async (input) => {
      // The restore point around the turn is taken on the computer; a stopped or failed turn keeps one too.
      const before = input.signal.aborted ? null : await beforeTurn(input.sessionId);
      let finished = false; let refused = false;
      /** A no to something named or to a card counts; the up-front question for a whole turn, which only says it will be asked later, does not. */
      const permit = async (request: PermissionRequest): Promise<PermissionAnswer> => {
        let card = false;
        const answer = await decide(input.sessionId, input.signal, { ...request, onCard: () => { card = true; return request.onCard?.() ?? true; } }, input.host);
        if (answer === "deny" && (card || request.detail?.command || request.detail?.path)) refused = true;
        return answer;
      };
      try { const result = await agent.runTurn({ ...input, host: { ...input.host, permit } }); finished = true; return result; }
      finally { await afterTurn(input.sessionId, newCodingCheckpointId(), before, finished && !refused && !input.signal.aborted); }
    },
    ready: (sessionId) => {
      if (getHouseholdSettingValue("coding.api.enabled") === false) return "A paired computer needs the coding API, which is turned off. Ask an admin to turn it on in Settings, AI and media, Coding.";
      const at = sessionId ? reach(sessionId) : null;
      if (at?.computer && !at.computer.revokedAt && !at.access) return "You no longer have access to that computer. Ask an admin to give it to you, then send again.";
      if (!at?.channel) return "That computer is not connected. Wake it, check its MaiPai helper is running, then send again.";
      if (at.channel.protocol < PI_PROTOCOL) return "That computer's MaiPai helper is too old to run Pi. Update the helper there, then send again.";
      if (!at.folderOk || (at.folder && !at.channel.folders.includes(at.folder))) return "That folder is no longer allowed on the computer. Add it in the helper's window there, or start a new session.";
      return null;
    },
  };
}

/** One permission for the person's session on a computer. A request that names nothing (Pi's up-front question for a whole turn) is yes only for file changes under a grant without asking; a command is asked when it is blocked, by name. */
async function decide(sessionId: string, signal: AbortSignal, request: PermissionRequest, host: CodingHost): Promise<PermissionAnswer> {
  const { computer, access, folder } = reach(sessionId);
  if (!computer || !access) return "deny";
  const personId = sessionRow(sessionId)!.personId;
  const note = (kind: AuditKind, command?: string): void => recordComputerAudit({ computerId: computer.id, personId, sessionId, kind, level: access.level, command });
  const what = request.detail?.command ?? request.detail?.path;
  if (!what && !(access.approval === "no_ask" && request.effect === "file_write")) return "deny";
  if (what) note("asked", what);
  // The grant is read again for each ask: a changed one is the one that decides.
  const now = reach(sessionId).access;
  const verdict = now ? await host.permit({ ...request, computer: { approval: now.approval, name: computer.name, level: now.level, folder } }) : "deny";
  const yes = verdict === "allow" && !signal.aborted && reach(sessionId).folderOk;
  if (what) note(yes ? "answered_yes" : "answered_no");
  return yes ? "allow" : "deny";
}
