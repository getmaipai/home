// Held-item log for Home discretion (docs/design/companion/discretion-design.md). Companion-owned.
import { db } from "@/db";
import { discretionLog, memoryRecords } from "@/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import type { SourceKind } from "./types";

export type LogKind = "held" | "withheld" | "alert_sent" | "leak";
export type AlertKind = "self_harm" | "injury";

/** One row of the owner's own log, newest first when read. */
export interface LogRow {
  id: string;
  kind: LogKind;
  at: string;
  memoryId: string | null;
  surface: string | null;
  listenerClasses: string[];
  reasoning: string | null;
  fadesAt: string | null;
  alertKind: AlertKind | null;
}

/** A held memory as the signed-in owner reads it back, with the newest reasoning kept for that record. */
export interface HeldItem {
  id: string;
  text: string;
  sourceKind: SourceKind | null;
  fadesAt: string | null;
  discretionTopics: string[];
  reasoning: string | null;
}

export interface LogViewer {
  personId: string;
  signedIn: boolean;
}

function parseList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Writes one log row and returns its id. An alert_sent row keeps no reasoning: the alert speaks for itself. */
export function appendLog(entry: {
  owner: string;
  kind: LogKind;
  memoryId?: string | null;
  surface?: string | null;
  listenerClasses?: string[];
  reasoning?: string | null;
  fadesAt?: string | null;
  alertKind?: AlertKind | null;
  now?: Date;
}): string {
  const id = `dlog-${crypto.randomUUID()}`;
  const at = (entry.now ?? new Date()).toISOString();
  const isAlert = entry.kind === "alert_sent";
  db.insert(discretionLog)
    .values({
      id,
      owner: entry.owner,
      kind: entry.kind,
      at,
      memoryId: entry.memoryId ?? null,
      surface: entry.surface ?? null,
      listenerClasses: JSON.stringify(entry.listenerClasses ?? []),
      reasoning: isAlert ? null : (entry.reasoning ?? null),
      fadesAt: entry.fadesAt ?? null,
      alertKind: isAlert ? (entry.alertKind ?? null) : null,
    })
    .run();
  return id;
}

/** Logs one memory as held on a surface, for the owner who can read it back when signed in. */
export function recordHeld(owner: string, memoryId: string, surface: string, listenerClasses: string[], reasoning: string, fadesAt: string | null): void {
  appendLog({ owner, kind: "held", memoryId, surface, listenerClasses, reasoning, fadesAt });
}

/** The owner's own log rows, newest first. Anyone else gets an empty list. */
export function readOwnLog(viewer: LogViewer, owner: string): LogRow[] {
  if (viewer.personId !== owner || !viewer.signedIn) return [];
  const rows = db.select().from(discretionLog).where(eq(discretionLog.owner, owner)).orderBy(desc(discretionLog.at), desc(discretionLog.id)).all();
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as LogKind,
    at: row.at,
    memoryId: row.memoryId,
    surface: row.surface,
    listenerClasses: parseList(row.listenerClasses),
    reasoning: row.reasoning,
    fadesAt: row.fadesAt,
    alertKind: (row.alertKind as AlertKind | null) ?? null,
  }));
}

/** How much each person holds, counts only: no text and no ids leave this. */
export function countsPerPerson(): { owner: string; count: number }[] {
  const rows = db
    .select({ owner: discretionLog.owner, count: sql<number>`count(*)` })
    .from(discretionLog)
    .where(eq(discretionLog.kind, "held"))
    .groupBy(discretionLog.owner)
    .all();
  return rows.map((row) => ({ owner: row.owner, count: row.count }));
}

/** The discretionary records behind the owner's held rows, newest reasoning per record. Empty for anyone else. */
export function ownLogHeldItems(viewer: LogViewer, owner: string): HeldItem[] {
  if (viewer.personId !== owner || !viewer.signedIn) return [];
  const records = db
    .select()
    .from(memoryRecords)
    .where(and(eq(memoryRecords.discretionOwner, owner), eq(memoryRecords.discretion, true)))
    .all();
  // One pass over the log, newest first: the first held row seen for a memory sets both its position
  // in the list and the reasoning shown for it, so the newest pass always wins.
  const reasoningByMemory = new Map<string, string | null>();
  const order = new Map<string, string>();
  for (const row of db.select().from(discretionLog).where(eq(discretionLog.owner, owner)).orderBy(desc(discretionLog.at), desc(discretionLog.id)).all()) {
    if (row.kind !== "held" || !row.memoryId || order.has(row.memoryId)) continue;
    order.set(row.memoryId, row.id);
    reasoningByMemory.set(row.memoryId, row.reasoning);
  }
  const byId = new Map(records.map((record) => [record.id, record]));
  const items: HeldItem[] = [];
  for (const memoryId of order.keys()) {
    const record = byId.get(memoryId);
    if (!record) continue;
    items.push({
      id: record.id,
      text: record.text,
      sourceKind: (record.sourceKind as SourceKind | null) ?? null,
      fadesAt: record.fadesAt,
      discretionTopics: parseList(record.discretionTopics),
      reasoning: reasoningByMemory.get(record.id) ?? null,
    });
  }
  return items;
}