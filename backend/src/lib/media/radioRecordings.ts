// RADIO-05: recordings are Stack media.fetch jobs. Home submits only a guarded public address; it never carries station audio.
import { and, eq, isNull, like } from "drizzle-orm";
import { copyFileSync, createReadStream, existsSync, rmSync, statSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { db } from "@/db";
import { mediaItems, mediaSources, people, radioRecordings } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newMediaItemId, newMediaSourceId } from "@/lib/id";
import { getStackClient } from "@/lib/stackEngine";
import { dataDir, ensureDataDir } from "@/lib/paths";
import { storeFile, attachmentFilePath } from "@/lib/attachments";
import { createHash } from "node:crypto";
import type { StackJob } from "@maipai/spec/stack/ts/stack-job.js";
import type { PersonRow } from "@/types";
import { checkStorageCap } from "@/lib/storage/usage";
import { mediaBandOf } from "./band";
import { registerMediaAppData, registerItemView } from "./appHost";
import { readableItem } from "./access";
import type { SavedStation } from "./radio";
import { stampMediaById } from "@/lib/filter/ratingsSweep";
import { publicRecordingAddress } from "./radioStream";
import { radioAddressDeps } from "@/routes/radioApp";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import { makeDir } from "@/lib/classFolders";

type ActiveRecording = { personId: string; station: SavedStation; jobId: string; outputDir: string; stopAt: string; timer: ReturnType<typeof setTimeout> | null; watcher: ReturnType<typeof setTimeout> | null };
export type RadioRecordingRow = typeof radioRecordings.$inferSelect;
const active = new Map<string, ActiveRecording>();
/** Minutes a recording may run when the person chooses "until stopped". */
export const MAX_UNTIL_STOPPED_MIN = 360;
const durations: Record<string, number> = { "15": 15, "30": 30, "60": 60, "120": 120, until_stopped: MAX_UNTIL_STOPPED_MIN };
const WATCH_INTERVAL_MS = 30_000;
const GIVE_UP_AFTER_MS = 24 * 3_600_000;
const finishing = new Set<string>();
let watchIntervalMs: number | null = null;
let rootsLock: Promise<unknown> = Promise.resolve();
const error = (status: 400 | 403 | 404 | 409 | 422 | 502, message: string) => ({ ok: false as const, status, error: message });

export type RecordingOutcome<T> = { ok: true; value: T } | ReturnType<typeof error>;

function sourceFor(owner: PersonRow): string {
  const existing = db.select({ id: mediaSources.id }).from(mediaSources).where(and(eq(mediaSources.ownerPersonId, owner.id), eq(mediaSources.label, "Radio recordings"), eq(mediaSources.provenance, "radio:recording"), isNull(mediaSources.deletedAt))).get();
  if (existing) return existing.id;
  const id = newMediaSourceId();
  const now = new Date().toISOString();
  db.insert(mediaSources).values({ id, kind: "root", scope: "person", ownerPersonId: owner.id, label: "Radio recordings", rootPath: "radio-recordings", rootKinds: JSON.stringify(["track"]), paused: true, visibleTo: JSON.stringify([owner.id]), createdAt: now, hlc: nextHlc(), provenance: "radio:recording" }).run();
  return id;
}

/** One read-modify-write of the Stack's media roots at a time, so two starts cannot drop each other's folder. */
function addWriteRoot(client: ReturnType<typeof getStackClient>, outputDir: string): Promise<void> {
  const run = rootsLock.then(async () => {
    const current = await client.mediaRoots();
    if (!current.write.includes(outputDir)) await client.setMediaRoots({ read: current.read, write: [...current.write, outputDir] });
  });
  rootsLock = run.catch(() => undefined);
  return run;
}

/** Forgets a recording: timers, the in-memory entry and the stored row. */
function forget(jobId: string): void {
  const entry = active.get(jobId);
  if (entry?.timer) clearTimeout(entry.timer);
  if (entry?.watcher) clearTimeout(entry.watcher);
  active.delete(jobId);
  db.delete(radioRecordings).where(eq(radioRecordings.jobId, jobId)).run();
}

const stationOf = (row: Pick<RadioRecordingRow, "stationId" | "stationName" | "stationUrl" | "personId">): SavedStation => ({ id: row.stationId, name: row.stationName, url: row.stationUrl, favicon: null, tags: [], country_code: null, codec: null, bitrate_kbps: null, hls: false, for_person_id: row.personId, added_by_person_id: null });

function armTimer(entry: ActiveRecording, delayMs: number): void {
  entry.timer = setTimeout(() => { void stopEntry(entry); }, Math.max(0, delayMs));
}

export async function startRadioRecording(person: PersonRow, station: SavedStation, length: string): Promise<RecordingOutcome<{ job_id: string; station_id: string }>> {
  if (mediaBandOf(person) === "child" || person.role === "guest") return error(403, NOT_AVAILABLE_HERE);
  if (!(length in durations)) return error(400, "Choose 15, 30, 60 or 120 minutes, or until stopped.");
  if ([...active.values()].some((r) => r.personId === person.id)) return error(409, "You already have a radio recording in progress.");
  if (active.size >= 4) return error(409, "Four recordings are already in progress in this home. Stop one before starting another.");
  const minutes = durations[length]!;
  const cap = checkStorageCap(person.role, person.id, minutes * 1_000_000);
  if (!cap.ok) return error(403, cap.error ?? "There is not enough room in the storage plan for this recording.");
  let url: string;
  try { url = await publicRecordingAddress(station, radioAddressDeps().dnsLookup); } catch { return error(422, "That station points to a private address. Recordings require a public HTTPS stream."); }
  const reservation = `starting:${person.id}`;
  active.set(reservation, { personId: person.id, station, jobId: reservation, outputDir: "", stopAt: "", timer: null, watcher: null });
  try {
    const client = getStackClient();
    const outputDir = resolve(dataDir, "radio-recordings", person.id);
    makeDir(outputDir, { recursive: true, mode: 0o700 });
    await addWriteRoot(client, outputDir);
    const job: StackJob = await client.submitJob({ kind: "media.fetch", input: { url, kind: "audio", person_initiated: true, subtitles: false, quality: "best", max_items: 1, output_dir: outputDir } });
    const startedAt = new Date();
    const stored: RadioRecordingRow = { jobId: job.id, personId: person.id, stationId: station.id, stationName: station.name, stationUrl: station.url, outputDir, startedAt: startedAt.toISOString(), stopAt: new Date(startedAt.getTime() + minutes * 60_000).toISOString(), state: "active" };
    db.insert(radioRecordings).values(stored).onConflictDoUpdate({ target: radioRecordings.jobId, set: stored }).run();
    const entry: ActiveRecording = { personId: person.id, station, jobId: job.id, outputDir, stopAt: stored.stopAt, timer: null, watcher: null };
    armTimer(entry, minutes * 60_000);
    active.delete(reservation);
    active.set(job.id, entry);
    watchRadioRecording(stored);
    return { ok: true, value: { job_id: job.id, station_id: station.id } };
  } catch { active.delete(reservation); return error(502, "The Stack could not start this recording. Try again later."); }
}

function jobResultFiles(result: unknown): Array<{ path: string; title?: string; duration_s?: number; media_type?: string; size_bytes?: number }> {
  if (!result || typeof result !== "object") return [];
  const r = result as Record<string, unknown>;
  const items = Array.isArray(r.items) ? r.items : [];
  return items.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const item = value as Record<string, unknown>;
    return typeof item.path === "string" ? [{ path: item.path, title: typeof item.title === "string" ? item.title : undefined, duration_s: typeof item.duration_s === "number" ? item.duration_s : undefined, media_type: typeof item.ext === "string" ? ({ mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", opus: "audio/opus", wav: "audio/wav", flac: "audio/flac" } as Record<string, string>)[item.ext] : undefined, size_bytes: typeof item.size_bytes === "number" ? item.size_bytes : undefined }] : [];
  });
}

const IN_PROGRESS = ["queued", "running", "paused", "stalled"];

function hashFile(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash("sha256");
    createReadStream(path).on("data", (chunk) => hash.update(chunk)).on("error", fail).on("end", () => done(hash.digest("hex")));
  });
}

async function finish(entry: { personId: string; station: SavedStation; jobId: string; outputDir: string }, suppliedJob?: StackJob, keepPartial = false): Promise<void> {
  if (finishing.has(entry.jobId)) return;
  finishing.add(entry.jobId);
  try { await finishOnce(entry, suppliedJob, keepPartial); } finally { finishing.delete(entry.jobId); }
}

async function finishOnce(entry: { personId: string; station: SavedStation; jobId: string; outputDir: string }, suppliedJob: StackJob | undefined, keepPartial: boolean): Promise<void> {
  const owner = db.select().from(people).where(eq(people.id, entry.personId)).get() as PersonRow | undefined;
  if (!owner) { forget(entry.jobId); return; }
  let job: StackJob;
  try { job = suppliedJob ?? await getStackClient().job(entry.jobId); } catch { return; }
  if (IN_PROGRESS.includes(job.state)) return;
  if (job.state !== "done" && !(keepPartial && job.state === "cancelled")) { forget(entry.jobId); return; }
  const files = jobResultFiles(job.result);
  if (!files.length) { forget(entry.jobId); return; }
  const outputDir = entry.outputDir;
  const sourceId = sourceFor(owner);
  for (const file of files) {
    const resolved = resolve(file.path);
    if (!resolved.startsWith(`${resolve(outputDir)}/`) || !existsSync(resolved)) continue;
    const mediaType = file.media_type ?? "audio/mpeg";
    const sha256 = await hashFile(resolved);
    const size = statSync(resolved).size;
    const fileId = `file-${crypto.randomUUID().replaceAll("-", "")}`;
    const storagePath = `people/${owner.id}/attachments/${fileId}`;
    const destination = attachmentFilePath(storagePath);
    makeDir(resolve(destination, ".."), { recursive: true, mode: 0o700 });
    const temporary = resolve(dirname(destination), `.${fileId}.radio-${entry.jobId.replace(/[^a-z0-9]/gi, "")}`);
    copyFileSync(resolved, temporary);
    let stored: ReturnType<typeof storeFile>;
    try { stored = storeFile(owner, { conversationId: null, turnId: null, mediaType, retention: "kept", provenance: `radio:recording:${entry.jobId}`, name: file.title ?? `${entry.station.name} recording`, staged: { path: temporary, size, sha256 } }); }
    finally { rmSync(temporary, { force: true }); } // storeFile renames the copy away; a deduplicated or refused file leaves it behind
    if (!stored.ok) continue;
    unlinkSync(resolved); // one copy: the attachment store has it now
    const now = new Date().toISOString();
    const id = newMediaItemId();
    db.insert(mediaItems).values({ id, kind: "track", title: file.title ?? `${entry.station.name} recording`, subtitle: entry.station.name, sourceId, locFileId: stored.value.id, mediaType, durationS: file.duration_s ?? null, size: stored.value.size, playable: "original", bandOk: "child", addedAt: now, createdAt: now, hlc: nextHlc(), provenance: `radio:recording:${entry.jobId}` }).run();
    stampMediaById(id); // RATE-INGEST-01: the stored rating, written with the row
  }
  forget(entry.jobId);
}

/** Polls the Stack every 30 s and imports the recording once its job has ended (a station that closed the stream, a Stack-side stop). */
export function watchRadioRecording(row: RadioRecordingRow): void {
  const entry = active.get(row.jobId);
  if (!entry) return;
  if (entry.watcher) clearTimeout(entry.watcher);
  const schedule = () => {
    const live = active.get(row.jobId);
    if (!live) return;
    live.watcher = setTimeout(() => { live.watcher = null; void trackBackgroundWork(tick().catch(() => undefined)); }, watchIntervalMs ?? WATCH_INTERVAL_MS);
  };
  const tick = async (): Promise<void> => {
    const live = active.get(row.jobId);
    if (!live) return;
    let job: StackJob | null = null;
    try { job = await getStackClient().job(row.jobId); } catch { job = null; }
    if (!active.has(row.jobId)) return;
    if (!job) {
      // The Stack is down or has lost the job: keep the row and try again, until a day past the stop time.
      if (Date.now() > new Date(row.stopAt).getTime() + GIVE_UP_AFTER_MS) { forget(row.jobId); return; }
      schedule();
      return;
    }
    try { if (!IN_PROGRESS.includes(job.state)) await finish(live, job, false); } catch { /* retried on the next tick */ }
    schedule();
  };
  schedule();
}

/** Boot: re-arm every stored recording's stop time, or finish at once the ones whose time passed while Home was down. */
export async function resumeRadioRecordings(): Promise<void> {
  for (const row of db.select().from(radioRecordings).all()) {
    if (active.has(row.jobId)) continue;
    const person = db.select({ id: people.id }).from(people).where(eq(people.id, row.personId)).get();
    if (!person) { db.delete(radioRecordings).where(eq(radioRecordings.jobId, row.jobId)).run(); continue; }
    const entry: ActiveRecording = { personId: row.personId, station: stationOf(row), jobId: row.jobId, outputDir: row.outputDir, stopAt: row.stopAt, timer: null, watcher: null };
    active.set(row.jobId, entry);
    const remaining = new Date(row.stopAt).getTime() - Date.now();
    if (remaining > 0) { armTimer(entry, remaining); watchRadioRecording(row); continue; }
    const client = getStackClient();
    let job: StackJob | undefined;
    try { job = await client.cancelJob(row.jobId); } catch { /* the job may be gone; read it below */ }
    try { await finish(entry, job && !IN_PROGRESS.includes(job.state) ? job : undefined, true); } catch { /* the watcher retries */ }
    if (active.has(row.jobId)) watchRadioRecording(row);
  }
}

/** True while this person has a recording running for the station (the Radio page shows Stop instead of Record). */
export function isRadioRecording(person: PersonRow, stationId: string): boolean {
  return [...active.values()].some((r) => r.personId === person.id && r.station.id === stationId);
}

async function stopEntry(entry: ActiveRecording): Promise<void> {
  try {
    const stopped = await getStackClient().cancelJob(entry.jobId);
    if (stopped.state === "done" || stopped.state === "cancelled") await finish(entry, stopped, true);
  } catch { /* retrieve and keep any partial output below */ }
  if (active.has(entry.jobId)) await finish(entry);
}

export async function stopRadioRecording(person: PersonRow, stationId: string): Promise<RecordingOutcome<{ stopped: boolean }>> {
  const entry = [...active.values()].find((r) => r.personId === person.id && r.station.id === stationId);
  if (!entry) return error(404, "There is no recording in progress for this station.");
  await stopEntry(entry);
  return { ok: true, value: { stopped: true } };
}


export function radioRecordingRows(person: PersonRow): Array<{ id: string; title: string; channel: string | null; summary: string; kind: "track"; thumbnail: null; backdrop: null; duration_s: number | null; copy_label: string }> {
  // Completed jobs are finalized on stop or by the watcher; this shelf lists only the person's own file backed items.
  return db.select({ item: mediaItems }).from(mediaItems)
    .innerJoin(mediaSources, and(eq(mediaSources.id, mediaItems.sourceId), eq(mediaSources.ownerPersonId, person.id)))
    .where(and(eq(mediaItems.kind, "track"), isNull(mediaItems.deletedAt), like(mediaItems.provenance, "radio:recording:%"))).all()
    .map(({ item }) => item)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((item) => ({ id: item.id, title: item.title, channel: item.subtitle, summary: item.subtitle ?? "Radio recording", kind: "track" as const, thumbnail: null, backdrop: null, duration_s: item.durationS, copy_label: "Saved" }));
}

export function radioRecordingItem(person: PersonRow, id: string): boolean {
  const item = readableItem(person, id);
  return Boolean(item?.provenance.startsWith("radio:recording:"));
}

registerMediaAppData("audio", (person, dataId, params) => {
  if (dataId !== "radio-recordings" && (dataId !== "radio" || params.scope !== "recordings")) return null;
  return radioRecordingRows(person);
});

registerItemView("audio", (person, item, view) => radioRecordingItem(person, item.id) ? { ...view, channel: item.subtitle, subtitle: item.subtitle, src: `/api/media/items/${encodeURIComponent(item.id)}/content` } : view);

export function __setRadioWatchIntervalForTests(ms: number | null): void { watchIntervalMs = ms; }
export function __resetRadioRecordingsForTests(): void {
  for (const e of active.values()) { if (e.timer) clearTimeout(e.timer); if (e.watcher) clearTimeout(e.watcher); }
  active.clear(); finishing.clear(); rootsLock = Promise.resolve(); watchIntervalMs = null;
}
