// Coding on another computer, slice 1 (docs/plans/other-computers-threat-review-2026-12-16.md, P1-P7): pairing codes, paired computers and the live
// channel to each. A hub frame names a folder by the name the computer reported and nothing else (P7): there is no frame that adds, renames or
// widens a folder, and no path ever leaves the hub. Rule 6a: nothing here logs a key, a code, a folder name, a message or an address.
import { randomInt } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { apiKeys, codingComputers, people } from "@/db/schema";
import { adultWhoAllowed, createHelperKey, revokeApiKey } from "@/lib/apiKeys";
import { isOwnerOrAdmin } from "@/lib/access";
import { accessFor, isLevel, liveGrants, mayUseComputers, type Level } from "@/lib/computerAccess";
import { recordComputerAudit } from "@/lib/computerAudit";
import { isOutsideAgentAudience } from "@/lib/audience";
import { randomSuffix } from "@/lib/id";
import { replayAgentServing } from "@/lib/codingReplay";
import { nextHlc } from "@/lib/hlc";
import { appendLogLine } from "@/lib/log";
import type { PersonRow } from "@/types";

export const PAIRING_MINUTES = 10;
export const PAIRING_TRIES = 5;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** One live code per person, in memory only: a restart voids them. */
const codes = new Map<string, { code: string; expiresAt: number; wrong: number }>();

export function createPairingCode(person: PersonRow, now = Date.now()): { code: string; expires_at: string } {
  const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  const expiresAt = now + PAIRING_MINUTES * 60_000;
  codes.set(person.id, { code, expiresAt, wrong: 0 });
  return { code, expires_at: new Date(expiresAt).toISOString() };
}

/** The person whose live code this is, spending it. A wrong code names nobody, so it counts against every live code (P1: five and it is void). */
function spendCode(entered: string, now: number): string | null {
  const code = entered.toUpperCase().replace(/[^A-Z0-9]/g, "");
  for (const [personId, held] of codes) if (held.expiresAt <= now) codes.delete(personId);
  for (const [personId, held] of codes) if (held.code === code) { codes.delete(personId); return personId; }
  for (const [personId, held] of codes) if (++held.wrong >= PAIRING_TRIES) codes.delete(personId);
  return null;
}

export const PAIRING_REFUSAL = "That code did not work. Make a new code in Home, under Code settings, and type it within 10 minutes.";

export function pairComputer(input: { code: string; name: string; platform: "macos" | "linux" }, now = Date.now()): { computer_id: string; key: string } | null {
  const personId = spendCode(input.code, now);
  const person = personId ? db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined : undefined;
  // Read again now: a person who lost access after making the code pairs nothing (P2).
  if (!person || !canPair(person)) return null;
  const setUpByPersonId = isOutsideAgentAudience(person) ? null : adultWhoAllowed(person);
  const id = `pc${randomSuffix(10)}`;
  const key = createHelperKey(person, input.name);
  const at = new Date(now).toISOString();
  db.insert(codingComputers).values({ id, pairedByPersonId: person.id, keyId: key.keyId, name: input.name, platform: input.platform, setUpByPersonId, createdAt: at, provenance: "Paired with a code", hlc: nextHlc(), updatedAt: at }).run();
  appendLogLine(`coding computer_paired computer=${id} person=${person.id}`);
  return { computer_id: id, key: key.secret };
}

type Row = typeof codingComputers.$inferSelect;
const keyLive = (keyId: string): boolean => {
  const key = db.select().from(apiKeys).where(eq(apiKeys.id, keyId)).get();
  return !!key && !key.revokedAt && key.status !== "revoked" && Date.parse(key.expiresAt) > Date.now();
};
export const computerByKey = (keyId: string): Row | null => db.select().from(codingComputers).where(and(eq(codingComputers.keyId, keyId), isNull(codingComputers.revokedAt))).get() ?? null;
/** Any computer, revoked ones too: its sessions stay computer sessions for ever. */
export const computerById = (id: string): Row | null => db.select().from(codingComputers).where(eq(codingComputers.id, id)).get() ?? null;
export const computerOfEnvironment = (environmentId: string): Row | null => (environmentId.startsWith("cenv-pc") ? computerById(environmentId.slice(5)) : null);

/** `person_id` is who paired it; `level` is the viewer's own, null when they hold no grant there. */
export interface ComputerWire { id: string; name: string; platform: string; person_id: string; created_at: string; last_seen_at: string | null; online: boolean; folders: string[]; set_up_by: string | null; level: Level | null; ceiling: Level; hub_host: boolean }
function wire(row: Row, viewerId: string | null, offered: boolean): ComputerWire {
  const access = viewerId ? accessFor(viewerId, row) : null;
  const online = channels.has(row.id) || demoComputer(row);
  // A connected computer's own list, now: the viewer sees their granted ones, an admin's list shows everything it offers.
  const reported = channels.get(row.id)?.folders ?? (demoComputer(row) ? row.offeredFolders ?? [] : []);
  return { id: row.id, name: row.name, platform: row.platform, person_id: row.pairedByPersonId, created_at: row.createdAt, last_seen_at: row.lastSeenAt, online,
    // An admin must be able to give access while the computer is off, so theirs falls back to what it last offered.
    folders: offered ? (online ? reported : row.offeredFolders ?? []) : reported.filter((f) => access?.folders.includes(f)),
    set_up_by: row.setUpByPersonId ? db.select().from(people).where(eq(people.id, row.setUpByPersonId)).get()?.displayName ?? null : null,
    level: access?.level ?? null, ceiling: row.ceiling, hub_host: row.hubHost };
}
/** The dev workbench serves its seeded computer through the replay agent: it counts as paired and online, with the folders it offers, and only while that agent serves. */
const demoComputer = (row: Row): boolean => row.provenance === "dev-seed" && replayAgentServing();
const pairedRows = (): Row[] => db.select().from(codingComputers).where(isNull(codingComputers.revokedAt)).all().filter((row) => demoComputer(row) || keyLive(row.keyId));
/** The computers this person may work on, with the folders their grant names. */
export const listOwnComputers = (personId: string): ComputerWire[] => pairedRows().filter((r) => accessFor(personId, r)).map((r) => wire(r, personId, false));
export const listAllComputers = (viewerId: string): ComputerWire[] => pairedRows().map((r) => wire(r, viewerId, true));

/** What the computer says of itself on connect. Only its own helper sends this; the hub cannot change it any other way. */
export function reportComputer(id: string, said: { folders: string[]; ceiling?: unknown; hubHost: boolean }): void {
  db.update(codingComputers).set({ offeredFolders: said.folders, ceiling: isLevel(said.ceiling) ? said.ceiling : "folders", hubHost: said.hubHost, lastSeenAt: new Date().toISOString() }).where(eq(codingComputers.id, id)).run();
}

/** The name shown for a computer. Its own record is the one place it is kept; pairing set it once and the computer never sends it again. */
export function renameComputer(id: string, name: string): boolean {
  const row = computerById(id);
  if (!row || row.revokedAt) return false;
  db.update(codingComputers).set({ name, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(codingComputers.id, id)).run();
  return true;
}

/** Revoke: the key dies and the channel closes at once (P5). */
export function revokeComputer(id: string): boolean {
  const row = computerById(id);
  if (!row || row.revokedAt) return false;
  const at = new Date().toISOString();
  revokeApiKey(row.pairedByPersonId, row.keyId);
  db.update(codingComputers).set({ revokedAt: at, updatedAt: at, hlc: nextHlc() }).where(eq(codingComputers.id, id)).run();
  channels.get(id)?.close(4401, "revoked");
  for (const grant of liveGrants(id)) recordComputerAudit({ computerId: id, personId: grant.personId, kind: "revoked", level: grant.level });
  appendLogLine(`coding computer_revoked computer=${id} person=${row.pairedByPersonId}`);
  return true;
}
export function touchComputer(id: string): void {
  db.update(codingComputers).set({ lastSeenAt: new Date().toISOString() }).where(eq(codingComputers.id, id)).run();
}

// ---- The live channel ---------------------------------------------------------------------------------------------------------------------

/** Every frame the hub may send. A folder is a name, never a path (P7). */
export type HubFrame =
  /** `protected` only narrows: folders on the hub's own computer the agent may not reach without `hub_data`. */
  | { t: "run"; engine: "pi"; protocol: number; session_id: string; folder: string; level: Level; hub_data: boolean; protected?: string[]; message: string; continue: boolean; env: Record<string, string> }
  | { t: "stop"; session_id: string }
  /** Restore points, and read-only looks at the session's folder; the computer answers `folder_result` with the same id. */
  | { t: "folder"; id: string; session_id: string; folder: string; level: string; op: "snapshot" | "plan" | "restore" | "test" | "list" | "search" | "read"; turns?: { before: string; after: string }[]; path?: string; query?: string; cap?: number; hub_data?: boolean; protected?: string[] };
/** `event` carries one line Pi printed in `--mode json`; a blocked tool result in it is how Pi asks, and ends the round at `done`. */
export type RunReply = { t: "event"; line: string } | { t: "done"; exit: number } | { t: "refused"; reason: string } | { t: "offline" };
/** 4401 ends the pairing on the computer; 4403 only closes, and the computer comes back when the household allows it. */
export type ShutCode = 4401 | 4403;
export const SHUT_REASON: Record<ShutCode, string> = { 4401: "revoked", 4403: "not available" };
export interface Channel {
  computerId: string; folders: string[]; gatewayUrl: string;
  /** The frame protocol the helper said in its hello (1 when it said nothing): 2 runs Pi. */
  protocol: number;
  send(frame: HubFrame): void;
  close(code: number, reason: string): void;
  /** The key and the household's switches, read again before anything is sent (P5): the close code when the channel must go, else null. */
  shut(): ShutCode | null;
  runs: Map<string, (reply: RunReply) => void>;
}
const channels = new Map<string, Channel>();
export const channelOf = (computerId: string): Channel | null => {
  const channel = channels.get(computerId);
  if (!channel) return null;
  const shut = channel.shut();
  if (shut === null) return channel;
  channel.close(shut, SHUT_REASON[shut]);
  return null;
};
/** One channel per computer: a newer connection replaces the older one. */
export function openChannel(channel: Channel): void {
  channels.get(channel.computerId)?.close(1000, "replaced");
  channels.set(channel.computerId, channel);
  touchComputer(channel.computerId);
}
export function dropChannel(channel: Channel): void {
  if (channels.get(channel.computerId) === channel) channels.delete(channel.computerId);
  for (const reply of [...channel.runs.values()]) reply({ t: "offline" });
  channel.runs.clear();
}

/** A folder name as the computer may report it: no separator, no control character, not a dot name. Anything else is dropped. */
export const isFolderName = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 100 && value !== "." && value !== ".." && !/[\/\\\x00-\x1f]/.test(value);
/** Pairing a computer is an admin's act (PC-GRANTS-01), and the admin passes the same admission as before. */
export const canPair = (person: PersonRow): boolean => isOwnerOrAdmin(person) && mayUseComputers(person);

/** Tests only. */
export function __resetComputersForTests(): void { codes.clear(); channels.clear(); }
