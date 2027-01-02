// One "Up next" list per person and media app: what they asked to play, in order. Ids are media ids, made file ids or "yt:<video>".
// Who may play each entry is judged when it is offered, never here.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";

const LIMIT = 100;
const keyOf = (appId: string): string => `media.up_next.${appId}`;

export function upNextIds(appId: string, personId: string): string[] {
  const row = db.select().from(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, keyOf(appId)))).get();
  try { const value = JSON.parse(row?.value ?? "[]") as unknown; return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []; } catch { return []; }
}

function write(appId: string, personId: string, ids: string[]): void {
  const value = JSON.stringify(ids.slice(0, LIMIT)), updatedAt = new Date().toISOString(), hlc = nextHlc();
  db.insert(settingsValues).values({ scope: `person:${personId}`, key: keyOf(appId), value, hlc, source: "home", updatedAt })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value, updatedAt, hlc } }).run();
}

/** "next" puts it at the front, "end" at the back; either way it is listed once. */
export function queueUpNext(appId: string, personId: string, id: string, at: "next" | "end"): void {
  const rest = upNextIds(appId, personId).filter((entry) => entry !== id);
  write(appId, personId, at === "next" ? [id, ...rest] : [...rest, id]);
}

/** Opening a queued item takes it off the list. */
export function playedFromUpNext(appId: string, personId: string, ...ids: string[]): void {
  const now = upNextIds(appId, personId);
  const rest = now.filter((entry) => !ids.includes(entry));
  if (rest.length !== now.length) write(appId, personId, rest);
}
