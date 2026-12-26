// APPROVAL-SCOPE-01: a person approves one scheduled task's outbound steps once, instead of each step. The approval is a list of the
// exact outbound payloads (a web search query, a browser address) given at hand-off. A call proceeds without the card only when
// its tool and payload equal one on that list, once each. Three things never widen it: a destination (a host) alone waives nothing and
// cannot be stored; a second query or address to the same host is a different payload and asks; and a send of any kind (mail, a
// message, a post, typed or submitted page text) is never covered. Adults only, own task only, never an unattended brief that read
// account mail. The store lives in this process on purpose: a restart ends every grant and the person approves again (stricter, no migration).
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { scheduledTasks } from "@/db/schema";
import { scheduleActor } from "@/lib/schedules/guard";
import { isAdultBand } from "@/lib/audience";

export type OutboundGrantTool = "websearch" | "browser";
export const OUTBOUND_GRANT_TOOLS: readonly OutboundGrantTool[] = ["websearch", "browser"];
export const OUTBOUND_GRANT_DAYS = 7;
export const OUTBOUND_GRANT_MAX_PAYLOADS = 20;
const DAY_MS = 86_400_000;

export type OutboundPayload = { tool: string; args: Record<string, unknown> };
type Entry = { key: string; used: boolean };
type Stored = { id: string; personId: string; taskId: string; tool: OutboundGrantTool; hosts: string[]; entries: Entry[]; expiresAt: number; revoked: boolean };
export type OutboundGrantView = { id: string; tool: OutboundGrantTool; payloads: number; payloads_left: number; expires_at: string };
export type OutboundGrantResult =
  | { ok: true; grant: OutboundGrantView }
  | { ok: false; reason: "not_allowed" | "no_task" | "unknown_tool" | "destination_only" | "covers_send" | "invalid"; text: string };

const grants = new Map<string, Stored>();
let counter = 0;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const SEND_WORD = /^(send|post|reply|forward|submit|publish|share|message|dm|tweet|email|mail)\b/;

/** True for any call that sends something out of the home rather than looking something up. No grant ever covers it. */
export function isSendCall(tool: string, args: Record<string, unknown>): boolean {
  if (tool === "mail" || tool === "messages" || tool === "message") return true;
  const action = str(args.action).toLowerCase();
  if (SEND_WORD.test(action)) return true;
  // Page text typed, pressed or selected goes into a form the page owns: that is a send, not a lookup.
  if (tool === "browser" && action === "act") return true;
  return false;
}

/** The host a payload goes to, or "" when it names none. */
export function payloadHost(tool: string, args: Record<string, unknown>): string {
  if (tool !== "browser") return "";
  try { const url = new URL(str(args.url)); return url.protocol === "https:" || url.protocol === "http:" ? url.hostname.toLowerCase() : ""; } catch { return ""; }
}

/** The exact payload as a comparable key, or null when the call carries no coverable payload. */
export function payloadKey(tool: string, args: Record<string, unknown>): string | null {
  if (isSendCall(tool, args)) return null;
  if (tool === "websearch") {
    const query = str(args.expression).trim().replace(/\s+/g, " ");
    return query === "" ? null : `websearch\u0000${query.toLowerCase()}`;
  }
  if (tool === "browser") {
    if (str(args.action) !== "open") return null;
    if (payloadHost(tool, args) === "") return null;
    try { const url = new URL(str(args.url).trim()); url.hash = ""; return `browser\u0000${url.toString()}\u0000${str(args.sign_in)}`; } catch { return null; }
  }
  return null;
}

const liveTask = (personId: string, taskId: string) => db.select().from(scheduledTasks)
  .where(and(eq(scheduledTasks.id, taskId), eq(scheduledTasks.person, personId), eq(scheduledTasks.kind, "turn"), isNull(scheduledTasks.deletedAt))).get();

/** Stores one grant for one of the person's own scheduled tasks: the exact payloads they approved, nothing else. */
export function createOutboundGrant(input: { person: { id: string; role: string }; taskId: string; tool: string; payloads?: OutboundPayload[]; destinations?: string[]; now?: Date }): OutboundGrantResult {
  const refuse = (reason: Exclude<OutboundGrantResult, { ok: true }>["reason"], text: string): OutboundGrantResult => ({ ok: false, reason, text });
  if (!scheduleActor(input.person)) return refuse("not_allowed", "Only an adult can let a task look things up without asking. Ask an adult in your household.");
  if (!OUTBOUND_GRANT_TOOLS.includes(input.tool as OutboundGrantTool)) return refuse("unknown_tool", "Only a web search or a web page can be approved ahead of time.");
  const payloads = input.payloads ?? [];
  if (payloads.length === 0) return refuse("destination_only", "Approving a website alone is not enough. List the exact searches or addresses the task may use.");
  if (payloads.length > OUTBOUND_GRANT_MAX_PAYLOADS) return refuse("invalid", `Approve at most ${OUTBOUND_GRANT_MAX_PAYLOADS} searches or addresses at once.`);
  if (payloads.some((item) => item.tool !== input.tool)) return refuse("invalid", "Every approved item must use the same tool.");
  if (payloads.some((item) => isSendCall(item.tool, item.args))) return refuse("covers_send", "Sending a message, an email, a post or text into a page always needs you at the moment it happens.");
  const keys = payloads.map((item) => payloadKey(item.tool, item.args));
  if (keys.some((key) => key === null)) return refuse("invalid", "Each approved item needs its exact search words or full web address.");
  if (!liveTask(input.person.id, input.taskId)) return refuse("no_task", "There is no scheduled task like that. Refresh the list and try again.");
  const now = (input.now ?? new Date()).getTime();
  const hosts = [...new Set([...(input.destinations ?? []).map((host) => host.trim().toLowerCase()), ...payloads.map((item) => payloadHost(item.tool, item.args))].filter(Boolean))];
  const stored: Stored = { id: `ogrant-${++counter}-${now.toString(36)}`, personId: input.person.id, taskId: input.taskId, tool: input.tool as OutboundGrantTool, hosts, entries: [...new Set(keys as string[])].map((key) => ({ key, used: false })), expiresAt: now + OUTBOUND_GRANT_DAYS * DAY_MS, revoked: false };
  grants.set(stored.id, stored);
  return { ok: true, grant: view(stored) };
}

const view = (grant: Stored): OutboundGrantView => ({ id: grant.id, tool: grant.tool, payloads: grant.entries.length, payloads_left: grant.entries.filter((entry) => !entry.used).length, expires_at: new Date(grant.expiresAt).toISOString() });

export function revokeOutboundGrant(personId: string, grantId: string): boolean {
  const grant = grants.get(grantId);
  if (!grant || grant.personId !== personId || grant.revoked) return false;
  grant.revoked = true;
  return true;
}

export function listOutboundGrants(personId: string, taskId: string): OutboundGrantView[] {
  return [...grants.values()].filter((grant) => grant.personId === personId && grant.taskId === taskId && !grant.revoked).map(view);
}

/** Test and shutdown hook: a restart ends every grant. */
export function clearOutboundGrants(): void { grants.clear(); }

export type OutboundClaim = { personId: string; taskId: string; tool: string; args: Record<string, unknown>; band: string; readonlyBrief?: boolean; now?: Date };

/** Clears one call without the card: adult, a live grant, and the call's exact payload on the list and not yet used. Never throws. */
export function claimOutboundGrant(input: OutboundClaim): { ok: true; grantId: string } | { ok: false } {
  try {
    if (!isAdultBand(input.band) || input.readonlyBrief === true) return { ok: false };
    const key = payloadKey(input.tool, input.args);
    if (key === null) return { ok: false };
    const now = (input.now ?? new Date()).getTime();
    const task = db.select().from(scheduledTasks).where(and(eq(scheduledTasks.id, input.taskId), eq(scheduledTasks.person, input.personId), isNull(scheduledTasks.deletedAt))).get();
    if (!task || task.state !== "active") return { ok: false };
    const host = payloadHost(input.tool, input.args);
    for (const grant of grants.values()) {
      if (grant.personId !== input.personId || grant.taskId !== input.taskId || grant.tool !== input.tool || grant.revoked || grant.expiresAt <= now) continue;
      if (host !== "" && !grant.hosts.includes(host)) continue;
      const entry = grant.entries.find((item) => item.key === key && !item.used);
      if (!entry) continue;
      entry.used = true;
      return { ok: true, grantId: grant.id };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}
