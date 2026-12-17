// The CodingAgent of a session on a paired computer: the same driver, floors and brake as a hub session (lib/codingOpencode.ts), with each agent
// round sent over the computer's channel instead of run in a hub sandbox. The computer's own helper enforces its sandbox and folder list.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { denyPendingFor } from "@/lib/codingBridge";
import { channelOf, computerOfEnvironment, type Channel, type ComputerAskFrame } from "@/lib/codingComputers";
import { accessFor } from "@/lib/computerAccess";
import { recordComputerAudit, type AuditKind } from "@/lib/computerAudit";
import { classDir, dataDir, repoRoot } from "@/lib/paths";
import { createOpenCodeAgent, type RunRound } from "@/lib/codingOpencode";
import { CodingTurnError, type CodingAgent } from "@/lib/codingTurns";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { Tier } from "@/lib/tiers";

const REFUSALS = ["folder_not_allowed", "sandbox_missing", "sandbox_leaks", "stopped", "update_pending", "agent_unverified", "no_access", "level_not_supported", "hub_data_refused", "agent_config"] as const;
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

/** What the agent wants, as the brake knows it. Anything unnamed is treated as a command, the strictest. */
const effectOf = (permission: string): "command" | "file_write" | "read" =>
  ["edit", "write", "patch"].includes(permission) ? "file_write" : ["read", "glob", "grep", "list", "todowrite", "todoread"].includes(permission) ? "read" : "command";

/** The computer says a command finished. Only that it did: its text is what was asked. */
function ranCommand(line: string): boolean {
  try {
    const event = JSON.parse(line) as { type?: unknown; part?: { tool?: unknown; state?: { status?: unknown } } };
    return event.type === "tool_use" && event.part?.tool === "bash" && event.part.state?.status === "completed";
  } catch { return false; }
}

const runRound: RunRound = ({ sessionId, message, continued, config, signal, onLine, permit }) => new Promise((resolve, reject) => {
  const { computer, channel, access, folder, folderOk } = reach(sessionId);
  if (!access) return reject(new CodingTurnError("no_access"));
  if (!channel) return reject(new CodingTurnError("computer_offline"));
  if (!folderOk || (folder && !channel.folders.includes(folder))) return reject(new CodingTurnError("folder_not_allowed"));
  if (signal.aborted) return resolve({ exit: null, stderrTail: "" });
  const end = (): void => { channel.runs.delete(sessionId); signal.removeEventListener("abort", onAbort); };
  const onAbort = (): void => { end(); note("stopped"); channel.send({ t: "stop", session_id: sessionId }); resolve({ exit: null, stderrTail: "" }); };
  const personId = sessionRow(sessionId)!.personId;
  const note = (kind: AuditKind, command?: string): void => recordComputerAudit({ computerId: computer!.id, personId, sessionId, kind, level: access.level, command });
  const asked = new Set<string>();
  const answer = async (ask: ComputerAskFrame): Promise<void> => {
    // The grant is read again for each ask: a changed one is the one that decides.
    const now = reach(sessionId).access;
    const effect = effectOf(ask.permission);
    const what = ask.command ?? ask.path ?? ask.permission;
    note("asked", what);
    const verdict = now ? await permit({ effect, detail: effect === "command" ? { command: what } : { path: what }, computer: { approval: now.approval, name: computer!.name, level: now.level, folder } }) : "deny";
    // Still allowed to work here when the yes arrives, or it is a no.
    const yes = verdict === "allow" && !signal.aborted && reach(sessionId).folderOk;
    note(yes ? "answered_yes" : "answered_no");
    channel.send({ t: "answer", session_id: sessionId, ask_id: ask.ask_id, reply: yes ? "once" : "reject" });
  };
  channel.runs.set(sessionId, (reply) => {
    if (reply.t === "event") { if (ranCommand(reply.line)) note("ran"); return onLine(reply.line); }
    // One card for one ask: a repeated id is not asked twice.
    if (reply.t === "ask") { if (!asked.has(reply.ask_id)) { asked.add(reply.ask_id); void answer(reply).catch(() => channel.send({ t: "answer", session_id: sessionId, ask_id: reply.ask_id, reply: "reject" })); } return; }
    end();
    if (reply.t === "done") note("exit");
    if (reply.t === "done") return resolve({ exit: reply.exit, stderrTail: "" });
    if (reply.t === "offline") return reject(new CodingTurnError("computer_offline"));
    reject(new CodingTurnError((REFUSALS as readonly string[]).includes(reply.reason) ? reply.reason as Refusal : "agent_exit"));
  });
  signal.addEventListener("abort", onAbort, { once: true });
  const guard = computer!.hubHost && !access.hubData ? { protected: hubFolders() } : {};
  note("started");
  channel.send({ t: "run", session_id: sessionId, folder, level: access.level, hub_data: access.hubData, ...guard, message, continue: continued, config });
});

/** Where Home is installed and keeps its data, as this hub knows them. */
const hubFolders = (): string[] => [...new Set([repoRoot, dataDir, classDir("backups"), classDir("received-backups")])];

export function createComputerCodingAgent(sessionKey: (input: { personId: string; sessionId: string; tier: Tier }) => Promise<string | null>): CodingAgent {
  const agent = createOpenCodeAgent({ runRound, sessionKey, canMintKeys: () => true, gatewayUrl: (sessionId) => (sessionId ? channelFor(sessionId)?.gatewayUrl ?? null : null) });
  return {
    ...agent,
    ready: (sessionId) => {
      if (getHouseholdSettingValue("coding.api.enabled") === false) return "A paired computer needs the coding API, which is turned off. Ask an admin to turn it on in Settings, Coding.";
      const at = sessionId ? reach(sessionId) : null;
      if (at?.computer && !at.computer.revokedAt && !at.access) return "You no longer have access to that computer. Ask an admin to give it to you, then send again.";
      if (!at?.channel) return "That computer is not connected. Wake it, check its MaiPai helper is running, then send again.";
      if (!at.folderOk || (at.folder && !at.channel.folders.includes(at.folder))) return "That folder is no longer allowed on the computer. Add it in the helper's window there, or start a new session.";
      return null;
    },
  };
}
