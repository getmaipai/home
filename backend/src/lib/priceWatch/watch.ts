// PRICEWATCH-01: a page one adult asked Home to check. The page is fetched plainly (no browser, no model, no account), the price is
// the one the page states about itself (readPrice.ts), and the comparison is arithmetic on the person's own number. Nothing is bought.
import { carriedCompanionId } from "@/lib/taskCompanion";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people, priceWatches } from "@/db/schema";
import { isAdultRole } from "@/lib/audience";
import { nextHlc } from "@/lib/hlc";
import { newPriceWatchId } from "@/lib/id";
import { guardedGet } from "@/lib/outbound";
import { trigger } from "@/lib/notifications";
import { readPrice } from "./readPrice";
import { capReached, recordSpend } from "@/lib/unattendedUsage";

export const MAX_WATCHES = 20;
const CHECK_EVERY_MS = 6 * 3_600_000;
const MAX_PAGE_BYTES = 2_000_000;
const STUCK_AFTER = 3;

export type WatchRow = typeof priceWatches.$inferSelect;
export type PageReader = (url: string) => Promise<string>;

export const fetchPage: PageReader = async (url) => {
  const response = await guardedGet(url, { schemePolicy: "https", bucket: { prefix: "watch", capacity: 2, refillPerSecond: 0.05 }, redirectCap: 3, signal: AbortSignal.timeout(15_000), accept: "text/html" });
  if (!response.ok) throw new Error(`the page answered ${response.status}`);
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size > MAX_PAGE_BYTES) { await reader.cancel(); break; }
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
};

export const listWatches = (personId: string): WatchRow[] =>
  db.select().from(priceWatches).where(and(eq(priceWatches.personId, personId), isNull(priceWatches.deletedAt))).all();

function own(personId: string, id: string): WatchRow | undefined {
  return listWatches(personId).find((row) => row.id === id);
}

/** One read of one watch, written back. The first good read waits for the person to confirm it before anything is compared. */
export async function checkWatch(row: WatchRow, read: PageReader = fetchPage, now = new Date()): Promise<WatchRow> {
  const at = now.toISOString();
  let seen: { at: string; price?: number; error?: string };
  let currency = row.currency;
  try {
    const stated = readPrice(await read(row.url));
    if (!stated) seen = { at, error: "no price stated on the page" };
    else if (currency && stated.currency && stated.currency !== currency) seen = { at, error: "the page changed currency" };
    else {
      seen = { at, price: stated.price };
      currency = currency ?? stated.currency;
    }
  } catch (error) {
    seen = { at, error: (error instanceof Error ? error.message : "the page could not be read").slice(0, 120) };
  }
  const failures = seen.price === undefined ? row.failures + 1 : 0;
  let status = row.status;
  if (failures >= STUCK_AFTER) status = "stuck";
  else if (seen.price !== undefined && status !== "confirming") status = seen.price <= row.below ? "reached" : "watching";
  const next = { ...row, currency, failures, status, observations: [...row.observations, seen].slice(-30), hlc: nextHlc() };
  db.update(priceWatches).set({ currency, failures, status, observations: next.observations, hlc: next.hlc }).where(and(eq(priceWatches.id, row.id), isNull(priceWatches.deletedAt))).run();
  const label = row.label ?? new URL(row.url).hostname;
  if (status === "reached" && row.status !== "reached") await trigger("watch.triggered", { label, price: `${currency ? `${currency} ` : ""}${seen.price}` }, { personId: row.personId, senderCompanionId: row.companionId });
  if (status === "stuck" && row.status !== "stuck") await trigger("watch.stuck", { label }, { personId: row.personId, senderCompanionId: row.companionId });
  return next;
}

export async function createWatch(personId: string, input: { url: string; below: number; label?: string }, read: PageReader = fetchPage, companionId: string | null = null): Promise<WatchRow | "full" | "refused"> {
  if (!isAdultRole(db.select().from(people).where(eq(people.id, personId)).get()?.role ?? "")) return "refused";
  if (listWatches(personId).length >= MAX_WATCHES) return "full";
  const row: WatchRow = { id: newPriceWatchId(), personId, url: input.url, label: input.label ?? null, below: input.below, currency: null, status: "confirming", failures: 0, observations: [], createdAt: new Date().toISOString(), deletedAt: null, provenance: "home", hlc: nextHlc(), companionId: carriedCompanionId(personId, companionId), pausedAt: null };
  db.insert(priceWatches).values(row).run();
  return checkWatch(row, read);
}

/** The person accepts the price Home read; from here on it is compared. Only a watch with a read price can be confirmed. */
export async function confirmWatch(personId: string, id: string): Promise<WatchRow | null> {
  const row = own(personId, id);
  const last = row?.observations.at(-1)?.price;
  if (!row || row.status !== "confirming" || last === undefined) return null;
  const status = last <= row.below ? "reached" : "watching";
  db.update(priceWatches).set({ status, hlc: nextHlc() }).where(eq(priceWatches.id, id)).run();
  return { ...row, status };
}

export function removeWatch(personId: string, id: string): boolean {
  if (!own(personId, id)) return false;
  db.update(priceWatches).set({ deletedAt: new Date().toISOString(), url: "", label: null, observations: [], hlc: nextHlc() }).where(eq(priceWatches.id, id)).run();
  return true;
}

export function setWatchPaused(personId: string, id: string, paused: boolean): boolean {
  const row = own(personId, id);
  if (!row) return false;
  db.update(priceWatches).set({ pausedAt: paused ? new Date().toISOString() : null, hlc: nextHlc() }).where(and(eq(priceWatches.id, id), eq(priceWatches.personId, personId), isNull(priceWatches.deletedAt))).run();
  return true;
}
const isPaused = (row: WatchRow) => row.pausedAt !== null;

export async function checkDueWatches(read: PageReader = fetchPage, now = new Date()): Promise<number> {
  const due = db.select().from(priceWatches).where(isNull(priceWatches.deletedAt)).all()
    .filter((row) => row.pausedAt === null && (row.status === "watching" || row.status === "reached") && now.getTime() - Date.parse(row.observations.at(-1)?.at ?? row.createdAt) >= CHECK_EVERY_MS);
  const adults = new Set(db.select().from(people).all().filter((person) => !person.deletedAt && isAdultRole(person.role)).map((person) => person.id));
  const mine = due.filter((row) => adults.has(row.personId));
  let checked = 0;
  for (const row of mine) {
    if (capReached(row.personId, undefined, now)) continue;
    await checkWatch(row, read, now);
    recordSpend(row.personId, { pages: 1 });
    checked++;
  }
  return checked;
}
