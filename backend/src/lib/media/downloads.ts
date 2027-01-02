// The one download mechanism every media source plugs into: when background downloads may run, and what survives a restart
// (the Stack job under way and the sentence about the last failure). A source is an adapter name plus its media_sources id.
// Household values outside the settings registry (registry keys are spec-owned).
import { and, eq, like } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";

export type DownloadAdapter = "youtube" | "podcast";

function read(key: string): unknown {
  const row = db.select().from(settingsValues).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, key))).get();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}
function write(key: string, value: unknown): void {
  const json = JSON.stringify(value), updatedAt = new Date().toISOString(), hlc = nextHlc();
  db.insert(settingsValues).values({ scope: "household", key, value: json, hlc, source: "home", updatedAt })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: json, updatedAt, hlc } }).run();
}
function drop(key: string): void {
  db.delete(settingsValues).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, key))).run();
}

// ---- when background downloads run ----

const WINDOWS: Record<string, (hour: number) => boolean> = {
  night: (hour) => hour >= 22 || hour < 6,
  early: (hour) => hour < 6,
  day: (hour) => hour >= 8 && hour < 18,
};
const WINDOW_KEY = "media.download_window";
export const DOWNLOAD_WINDOW_CHOICES = ["any", "night", "early", "day"] as const;
export type DownloadWindow = (typeof DOWNLOAD_WINDOW_CHOICES)[number];
export function downloadWindow(): DownloadWindow {
  const value = read(WINDOW_KEY);
  return DOWNLOAD_WINDOW_CHOICES.find((choice) => choice === value) ?? "any";
}
/** The caller checks who may choose. */
export function setDownloadWindow(choice: DownloadWindow): void { write(WINDOW_KEY, choice); }
/** Whether background downloads may run now (this computer's clock). A person's own save never asks. */
export function insideDownloadWindow(at: Date = new Date()): boolean {
  return WINDOWS[downloadWindow()]?.(at.getHours()) ?? true;
}

// ---- who hears about new items ----

const mutedKey = (adapter: DownloadAdapter, sourceId: string): string => `media.muted.${adapter}.${sourceId}`;
export function sourceNotifies(adapter: DownloadAdapter, sourceId: string): boolean { return read(mutedKey(adapter, sourceId)) !== true; }
export function setSourceNotifies(adapter: DownloadAdapter, sourceId: string, on: boolean): void {
  if (on) drop(mutedKey(adapter, sourceId)); else write(mutedKey(adapter, sourceId), true);
}

// ---- facts about an item that the media record has no field for ----

const viewsKey = (adapter: DownloadAdapter, itemId: string): string => `media.views.${adapter}.${itemId}`;
export function rememberViews(adapter: DownloadAdapter, itemId: string, views: number | null | undefined): void {
  if (typeof views === "number" && Number.isFinite(views) && views >= 0) write(viewsKey(adapter, itemId), Math.round(views));
}
/** "1.2M views", or "" when the source never said. */
export function viewsLabel(adapter: DownloadAdapter, itemId: string): string {
  const views = read(viewsKey(adapter, itemId));
  return typeof views === "number" ? `${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(views)} views` : "";
}

// ---- what survives a restart ----

export type StoredJob = { job: string; request: string };
const jobKey = (adapter: DownloadAdapter, sourceId: string): string => `media.job.${adapter}.${sourceId}`;
const failureKey = (adapter: DownloadAdapter, sourceId: string): string => `media.failure.${adapter}.${sourceId}`;

export function storedJob(adapter: DownloadAdapter, sourceId: string): StoredJob | null {
  const value = read(jobKey(adapter, sourceId)) as Partial<StoredJob> | null;
  return typeof value?.job === "string" && typeof value.request === "string" ? { job: value.job, request: value.request } : null;
}
export function rememberJob(adapter: DownloadAdapter, sourceId: string, job: StoredJob): void { write(jobKey(adapter, sourceId), job); }
export function forgetJob(adapter: DownloadAdapter, sourceId: string): void { drop(jobKey(adapter, sourceId)); }
/** Sources with a download that a restart interrupted. */
export function interruptedSources(adapter: DownloadAdapter): string[] {
  const prefix = jobKey(adapter, "");
  return db.select({ key: settingsValues.key }).from(settingsValues).where(and(eq(settingsValues.scope, "household"), like(settingsValues.key, `${prefix}%`))).all().map((row) => row.key.slice(prefix.length));
}

export function downloadFailure(adapter: DownloadAdapter, sourceId: string): string | null {
  const value = read(failureKey(adapter, sourceId));
  return typeof value === "string" ? value : null;
}
export function setDownloadFailure(adapter: DownloadAdapter, sourceId: string, sentence: string | null): void {
  if (sentence) write(failureKey(adapter, sourceId), sentence); else drop(failureKey(adapter, sourceId));
}
