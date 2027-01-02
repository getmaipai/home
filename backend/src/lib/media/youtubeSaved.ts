// MEDIA-ONLINE-01 (docs/design/youtube-in-home-2027-01-01.md): saved copies and followed channels. Home never talks to the video
// service itself: every request is a Stack job or a Stack read, and only a Stack that has the household service wall is used
// (RULES.md V2). One follow is one `media_sources` row per follower, so each follower has their own save rules. Nothing is retried:
// a quiet answer rests every follow until the Stack's own time. Serving stays with lib/media/access.ts (YT-GATE-01).
import { queryItems } from "@/lib/media/appHost";
import { keepYouTubePicture } from "./youtubePictures";
import { and, eq, inArray, isNull } from "drizzle-orm";
import serviceWall from "@maipai/spec/vocab/service-wall.json";
import { MediaSource as MediaSourceSchema } from "@maipai/spec/gen/ts/media-source.js";
import type { StackJob } from "@maipai/spec/stack/ts/stack-job.js";
import { db } from "@/db";
import { mediaItems, mediaSources, people, settingsValues } from "@/db/schema";
import { audienceBand, isAdultBand, isGuestRole } from "@/lib/audience";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import { nextHlc } from "@/lib/hlc";
import { newMediaItemId, newMediaSourceId } from "@/lib/id";
import { StackError } from "@/lib/stack/errors";
import { getStackClient, isRemoteStackSelected } from "@/lib/stackEngine";
import { getHouseholdSettingValue } from "@/lib/settings";
import { transcribeJob } from "@/lib/transcripts/stack";
import { createTranscript } from "@/lib/transcripts/store";
import type { PersonRow } from "@/types";
import { bandOkAtIngest } from "./band";
import { knownWebVideo } from "./youtubeBrowse";
import { downloadFailure, forgetJob, insideDownloadWindow, interruptedSources, rememberJob, rememberViews, setDownloadFailure, sourceNotifies, storedJob } from "./downloads";
import { createFetchedFileFromPath } from "./fetchedFiles";
import { removeItem } from "./items";
import { archivePath } from "./sources";
import { itemFromRow, itemToRow, MediaItem, sourceFromRow, type MediaSource } from "./model";
import { getProgress } from "./progress";
import { trigger } from "@/lib/notifications";
import { filterWebVideos } from "./webWatch";
import { webVideoLookup } from "./youtubeLookup";

type SourceRow = typeof mediaSources.$inferSelect;
type Fail = { ok: false; status: 400 | 403 | 404; error: string };

const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const QUIET_CODES = new Set(["media_quiet_mode", "rate_limited", "login_wall", "service_stopped", "service_cap"]);
const DEFAULT_LABEL = { channel: "Followed channel", link: "Saved video" } as const;
const POLL_MS = 500;
const JOB_DEADLINE_MS = 3 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const UNSAFE = "An adult can add and change saved videos and followed channels.";
const now = () => new Date().toISOString();

export function youtubeUrl(value: string, kind: "link" | "channel"): { url: string; id: string | null } | null {
  let parsed: URL;
  try { parsed = new URL(value.trim()); } catch { return null; }
  if (parsed.protocol !== "https:" || !HOSTS.has(parsed.hostname.toLowerCase()) || parsed.username || parsed.password || parsed.port) return null;
  const pieces = parsed.pathname.split("/").filter(Boolean);
  if (kind === "link") {
    const id = parsed.hostname === "youtu.be" ? pieces[0] : pieces[0] === "watch" ? parsed.searchParams.get("v") : ["shorts", "live"].includes(pieces[0] ?? "") ? pieces[1] : null;
    if (!id || !VIDEO_ID.test(id)) return null;
    return { url: `https://www.youtube.com/watch?v=${id}`, id };
  }
  if (parsed.hostname === "youtu.be") return null;
  const [first = "", second = ""] = pieces;
  if (first === "channel" && CHANNEL_ID.test(second)) return { url: `https://www.youtube.com/channel/${second}`, id: second };
  if (first.startsWith("@") && first.length > 1) return { url: `https://www.youtube.com/${first}`, id: null };
  if ((first === "c" || first === "user") && second) return { url: `https://www.youtube.com/${first}/${second}`, id: null };
  return null;
}

// ---- who may manage, and what they see ----

/** Only an adult (never a guest) adds or changes a follow. A child never adds a source. */
export function managesFollows(actor: PersonRow): boolean {
  return !isGuestRole(actor.role) && isAdultBand(audienceBand(actor));
}

function managedBy(actor: PersonRow, row: SourceRow): boolean {
  return (row.kind === "link" || row.kind === "channel") && (row.ownerPersonId === actor.id || row.provenance === `person:${actor.id}`);
}

function liveFollowRows(): SourceRow[] {
  // The holder of videos synced from a linked account (lib/youtubeSync.ts) has no address and is not a follow.
  return db.select().from(mediaSources).where(and(inArray(mediaSources.kind, ["link", "channel"]), isNull(mediaSources.deletedAt))).all()
    .filter((row) => !(row.kind === "link" && row.provenance.startsWith("youtube-account:")));
}

function personById(id: string | null): PersonRow | null {
  if (!id) return null;
  const row = db.select().from(people).where(eq(people.id, id)).get() as PersonRow | undefined;
  return row && !row.deletedAt ? row : null;
}

/** People an adult can save for, themselves first. */
export function followTargets(actor: PersonRow): PersonRow[] {
  if (!managesFollows(actor)) return [];
  const rows = (db.select().from(people).all() as PersonRow[]).filter((person) => !person.deletedAt && !isGuestRole(person.role));
  return rows.sort((a, b) => Number(b.id === actor.id) - Number(a.id === actor.id));
}

// The address as the adult typed it is kept in the source's archive: a check rewrites a channel's url to its id (nameSource).
const TYPED = "follow-address:";

function typedAddress(row: SourceRow): string | null {
  return (JSON.parse(row.archive) as string[]).find((entry) => entry.startsWith(TYPED))?.slice(TYPED.length) ?? null;
}

/** What the adult's list calls a follow: its title once known, else the end of the link they typed. */
export function followName(row: SourceRow): string {
  if (row.label !== DEFAULT_LABEL[row.kind as "link" | "channel"]) return row.label;
  const typed = typedAddress(row) ?? row.url ?? "";
  const tail = typed.split(/[/=]/).pop() || row.label;
  // A channel id is not a name.
  return CHANNEL_ID.test(tail) ? row.label : tail;
}

/** A followed channel in the downloads list: its name as the person's own saved videos carry it, else what followName knows. */
function channelTitle(actor: PersonRow, row: SourceRow): string {
  const id = /\/channel\/([^/?#]+)/.exec(row.url ?? "")?.[1];
  const named = row.label === DEFAULT_LABEL.channel && id ? queryItems(actor, "video").find((item) => item.external?.channel_id === id)?.external?.channel_name : undefined;
  const name = typeof named === "string" && named ? named : followName(row);
  return name === DEFAULT_LABEL.channel ? "A followed channel" : name;
}

const running = new Set<string>();
// A person's save stands in line behind the one running; it is shown as waiting, and can be cancelled there.
const waiting = new Set<string>();
export const WAITING = "Waiting for another save to finish.";
const activeJobs = new Map<string, { job: string; title: string; percent: number | null; bytes: number | null; total_bytes: number | null }>();
const cancelledSources = new Set<string>();

/** One plain line about a follow. The stored status survives a restart; the error sentence lasts until one. */
export function followStateText(row: Pick<SourceRow, "id" | "lastStatus" | "paused" | "lastCheckedAt">): string {
  if (running.has(row.id)) return "Working on it.";
  if (waiting.has(row.id)) return WAITING;
  if (row.paused) return "Paused.";
  if (turnedOff()) return "YouTube is turned off. Turn it on in Settings to save videos.";
  if (row.lastStatus === "ok") return "Up to date.";
  if (row.lastStatus === "quiet") return (downloadFailure("youtube", row.id) ?? "YouTube asked us to slow down. Home will try again later.") + lastTriedSentence(row.lastCheckedAt);
  if (row.lastStatus === "failed") return (downloadFailure("youtube", row.id) ?? "The last try failed. Try again later.") + lastTriedSentence(row.lastCheckedAt);
  return "Waiting to start.";
}

/** One sentence about how long ago the last try was, or nothing when no time is stored. */
function lastTriedSentence(lastCheckedAt: string | null): string {
  if (!lastCheckedAt) return "";
  const hours = (Date.now() - Date.parse(lastCheckedAt)) / 3_600_000;
  if (hours < 1) return " Last tried just now.";
  if (hours < 24) {
    const n = Math.floor(hours);
    return ` Last tried ${n === 1 ? "1 hour" : `${n} hours`} ago.`;
  }
  const n = Math.floor(hours / 24);
  return ` Last tried ${n === 1 ? "1 day" : `${n} days`} ago.`;
}

export function listFollows(actor: PersonRow): Array<{ source: MediaSource; row: SourceRow; follower: PersonRow | null }> {
  if (!managesFollows(actor)) return [];
  return liveFollowRows().filter((row) => managedBy(actor, row)).map((row) => ({ source: sourceFromRow(row), row, follower: personById(row.ownerPersonId) }));
}

export function activeYouTubeDownloads(actor: PersonRow) {
  if (!managesFollows(actor)) return [];
  const queued = liveFollowRows().filter((row) => waiting.has(row.id) && !activeJobs.has(row.id) && managedBy(actor, row)).map((row) => {
    const id = /(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/.exec(row.url ?? "")?.[1];
    return { source_id: row.id, job: "", title: (id ? knownWebVideo(id)?.title : undefined) ?? (row.kind === "channel" ? channelTitle(actor, row) : "A YouTube video"), percent: null, bytes: null, total_bytes: null, waiting: true };
  });
  return [...queued, ...[...activeJobs.entries()].filter(([id]) => { const row = liveFollowRows().find((candidate) => candidate.id === id); return !!row && managedBy(actor, row); }).map(([source_id, job]) => ({ source_id, ...job })).map((job) => ({ ...job, waiting: false }))];
}

export async function cancelYouTubeDownload(actor: PersonRow, sourceId: string): Promise<boolean> {
  const row = managedRow(actor, sourceId);
  if ("ok" in row) return false;
  if (!activeJobs.has(sourceId)) return waiting.delete(sourceId);
  cancelledSources.add(sourceId);
  try { await getStackClient().cancelJob(activeJobs.get(sourceId)!.job); } catch { /* Polling will report a Stack cancellation or failure. */ }
  return true;
}

const autoDefaults = { save: "video", keep_latest: null, remove_watched: false, max_per_check: 2, quality_max_height: null };

function parseAuto(current: string, patch: Record<string, unknown>): string | null {
  const parsed = MediaSourceSchema.shape.auto.safeParse({ ...autoDefaults, ...(JSON.parse(current) as object), ...patch });
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

export function createFollow(actor: PersonRow, input: { url: string; kind: "link" | "channel"; person_id?: string; label?: string; auto?: Record<string, unknown> }): { ok: true; source: MediaSource } | Fail {
  if (!managesFollows(actor)) return { ok: false, status: 403, error: UNSAFE };
  const address = youtubeUrl(input.url, input.kind);
  if (!address) return { ok: false, status: 400, error: input.kind === "channel" ? "Paste the link of a YouTube channel page, such as https://www.youtube.com/@name." : "Paste the https link of one YouTube video." };
  const follower = personById(input.person_id || actor.id);
  if (!follower || isGuestRole(follower.role)) return { ok: false, status: 400, error: "Choose someone in the household to save this for." };
  const same = liveFollowRows().find((row) => row.kind === input.kind && row.ownerPersonId === follower.id && (row.url === address.url || typedAddress(row) === address.url));
  // Adding the same link again keeps the rules already chosen for it.
  const auto = parseAuto(same?.auto ?? "{}", input.auto ?? {});
  if (!auto) return { ok: false, status: 400, error: "Check the save rules, then try again." };
  if (same) {
    if (!managedBy(actor, same)) return { ok: false, status: 403, error: "Another adult already set this up for them." };
    db.update(mediaSources).set({ auto, paused: false, hlc: nextHlc() }).where(eq(mediaSources.id, same.id)).run();
    return { ok: true, source: sourceFromRow(db.select().from(mediaSources).where(eq(mediaSources.id, same.id)).get()!) };
  }
  const id = newMediaSourceId();
  db.insert(mediaSources).values({
    id, kind: input.kind, scope: "person", ownerPersonId: follower.id, label: input.label?.trim() || DEFAULT_LABEL[input.kind], url: address.url, auto,
    archive: JSON.stringify([TYPED + address.url]), pollMinutes: 60, visibleTo: JSON.stringify([follower.id]), createdAt: now(), hlc: nextHlc(), provenance: `person:${actor.id}`,
  }).run();
  return { ok: true, source: sourceFromRow(db.select().from(mediaSources).where(eq(mediaSources.id, id)).get()!) };
}

function managedRow(actor: PersonRow, id: string): SourceRow | Fail {
  if (!managesFollows(actor)) return { ok: false, status: 403, error: UNSAFE };
  const row = liveFollowRows().find((candidate) => candidate.id === id);
  return row && managedBy(actor, row) ? row : { ok: false, status: 404, error: "That follow is not in your list." };
}

export function updateFollow(actor: PersonRow, id: string, patch: { paused?: boolean; auto?: Record<string, unknown> }): { ok: true; source: MediaSource } | Fail {
  const row = managedRow(actor, id);
  if ("ok" in row) return row;
  const auto = patch.auto ? parseAuto(row.auto, patch.auto) : row.auto;
  if (!auto) return { ok: false, status: 400, error: "Check the save rules, then try again." };
  db.update(mediaSources).set({ paused: patch.paused ?? row.paused, auto, hlc: nextHlc() }).where(eq(mediaSources.id, id)).run();
  return { ok: true, source: sourceFromRow(db.select().from(mediaSources).where(eq(mediaSources.id, id)).get()!) };
}

export function pausePersonFollows(actor: PersonRow, personId: string | undefined, paused: boolean): { ok: true } | Fail {
  if (!managesFollows(actor)) return { ok: false, status: 403, error: UNSAFE };
  const rows = liveFollowRows().filter((row) => (!personId || row.ownerPersonId === personId) && managedBy(actor, row));
  for (const row of rows) db.update(mediaSources).set({ paused, hlc: nextHlc() }).where(eq(mediaSources.id, row.id)).run();
  return { ok: true };
}

/** YouTube turned off stops every download: the scheduled checks, queued saves and a run already under way. */
const turnedOff = (): boolean => getHouseholdSettingValue("youtube.enabled") !== true;
const TURNED_OFF = "YouTube is turned off. Turn it on in Settings, then try again.";

function currentFollow(id: string): SourceRow | null {
  return liveFollowRows().find((row) => row.id === id) ?? null;
}

function countArg(count: number): number | null { return Number.isInteger(count) && count >= 1 && count <= 10 ? count : null; }

function runFollowAction(actor: PersonRow, id: string, count: number, mode: "save-now" | "catch-up"): { ok: true } | Fail {
  const row = managedRow(actor, id);
  if ("ok" in row) return row;
  if (row.paused) return { ok: false, status: 400, error: "This follow is paused. Resume it before saving videos." };
  if (turnedOff()) return { ok: false, status: 400, error: TURNED_OFF };
  const amount = countArg(count);
  if (amount === null) return { ok: false, status: 400, error: "Choose between 1 and 10 videos." };
  enqueue(async () => {
    const source = currentFollow(id);
    const follower = personById(source?.ownerPersonId ?? null);
    if (!source || !follower || source.paused || turnedOff()) return;
    if (source.kind !== "channel") {
      await runOne(id, true, new Map());
      return;
    }
    if (mode === "save-now") await saveNowChannel(source, follower, amount);
    else await catchUpChannel(source, follower, amount);
  });
  return { ok: true };
}

export function saveNow(actor: PersonRow, id: string, count: number): { ok: true } | Fail {
  return runFollowAction(actor, id, count, "save-now");
}

export function catchUp(actor: PersonRow, id: string, count: number): { ok: true } | Fail {
  return runFollowAction(actor, id, count, "catch-up");
}

export function removeFollow(actor: PersonRow, id: string): { ok: true } | Fail {
  const row = managedRow(actor, id);
  if ("ok" in row) return row;
  // Its saved videos go to Trash, where they stop counting once emptied.
  for (const item of db.select({ id: mediaItems.id }).from(mediaItems).where(and(eq(mediaItems.sourceId, id), isNull(mediaItems.deletedAt))).all()) removeItem(item.id);
  db.update(mediaSources).set({ deletedAt: now(), trashUntil: new Date(Date.now() + 30 * DAY_MS).toISOString(), hlc: nextHlc() }).where(eq(mediaSources.id, id)).run();
  return { ok: true };
}

// ---- the Stack ----

class FetchFailed extends Error {
  constructor(message: string, readonly code: string | null) { super(message); }
}

class Quiet extends Error {
  constructor(readonly until: string | null) { super(until ? `YouTube asked us to slow down. Try again after ${until}.` : "YouTube asked us to slow down. Try again later."); }
}

function quietFrom(error: unknown): Quiet | null {
  if (!(error instanceof StackError)) return null;
  let body: { code?: string; quiet_until?: string; error?: { code?: string } } = {};
  try { body = JSON.parse(error.body ?? "{}"); } catch { /* not JSON */ }
  const codes = [error.refusalKind, error.reason, body.code, body.error?.code];
  return codes.some((code) => code && QUIET_CODES.has(code)) ? new Quiet(body.quiet_until ?? null) : null;
}

/** Why no request may be sent right now, or null. RULES.md V2: only a Stack with the service wall may reach YouTube. */
async function stackRefusal(): Promise<string | null> {
  if (isRemoteStackSelected()) return "Saving videos needs the AI engine on this computer. Choose it in Settings, then try again.";
  try {
    const rows = (await getStackClient().privacy?.())?.rows ?? [];
    return rows.some((row) => row.id === "youtube-read") ? null : "The AI engine needs an update before Home can save videos. Update it in Settings, then try again.";
  } catch {
    return "The AI engine is not answering. Check that it is running, then try again.";
  }
}
export const youtubeMediaFetchRefusal = stackRefusal;

/** One media.fetch job, its result handed to `use`, and its output folder released whatever happens. */
export async function mediaFetch(input: Record<string, unknown>, use: (entries: FetchedEntry[]) => Promise<void>, sourceId = typeof input.archive_key === "string" ? input.archive_key : null): Promise<void> {
  const until = restingUntil();
  if (until) throw new Quiet(until);
  const client = getStackClient();
  // A download a restart interrupted is picked up where the Stack has it, not fetched again.
  const request = JSON.stringify(input);
  const before = sourceId ? storedJob("youtube", sourceId) : null;
  const resumed = before?.request === request ? await client.job(before.job).catch(() => null) : null;
  let job: StackJob = resumed && ["queued", "running", "paused", "stalled", "done"].includes(resumed.state) ? resumed : await client.submitJob({ kind: "media.fetch", input });
  if (sourceId) rememberJob("youtube", sourceId, { job: job.id, request });
  const asked = typeof input.url === "string" ? /(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/.exec(input.url)?.[1] : undefined;
  const title = (asked ? knownWebVideo(asked)?.title : undefined) ?? "A YouTube video";
  try {
    if (sourceId) activeJobs.set(sourceId, { job: job.id, title, percent: null, bytes: null, total_bytes: null });
    const deadline = Date.now() + JOB_DEADLINE_MS;
    while (["queued", "running", "paused", "stalled"].includes(job.state)) {
      if (sourceId && cancelledSources.has(sourceId)) throw new Error("Download cancelled.");
      if (Date.now() > deadline) throw new Error("The save took too long. Try again later.");
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      job = await client.job(job.id);
      if (sourceId) {
        // The engine counts in completedBytes of totalBytes; a total of zero means it does not know yet.
        const bytes = job.completedBytes || null, total = job.totalBytes || null;
        activeJobs.set(sourceId, { job: job.id, title, percent: bytes !== null && total !== null ? Math.min(100, (bytes / total) * 100) : null, bytes, total_bytes: total });
      }
    }
    const result = (job.result ?? {}) as { code?: string; quiet_until?: string; items?: FetchedEntry[] };
    if (job.state !== "done") {
      if (result.code && QUIET_CODES.has(result.code)) throw new Quiet(result.quiet_until ?? null);
      throw new FetchFailed(job.reason ?? "The save did not finish. Try again later.", result.code ?? null);
    }
    await use(result.items ?? []);
  } finally {
    if (sourceId) { activeJobs.delete(sourceId); cancelledSources.delete(sourceId); forgetJob("youtube", sourceId); }
    await client.releaseMediaOutput?.(job.id).catch(() => undefined);
  }
}

/** Keep the Stack output lease until the response body is consumed or cancelled. */
export async function mediaFetchResponse(input: Record<string, unknown>, makeResponse: (entries: FetchedEntry[]) => Promise<Response>): Promise<Response> {
  const refusal = await stackRefusal();
  if (refusal) throw new Error(refusal);
  const until = restingUntil();
  if (until) throw new Quiet(until);
  const client = getStackClient();
  let job: StackJob = await client.submitJob({ kind: "media.fetch", input });
  const deadline = Date.now() + JOB_DEADLINE_MS;
  while (["queued", "running", "paused", "stalled"].includes(job.state)) {
    if (Date.now() > deadline) { await client.releaseMediaOutput?.(job.id).catch(() => undefined); throw new Error("The save took too long. Try again later."); }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    job = await client.job(job.id);
  }
  const result = (job.result ?? {}) as { code?: string; quiet_until?: string; items?: FetchedEntry[] };
  if (job.state !== "done") {
    await client.releaseMediaOutput?.(job.id).catch(() => undefined);
    if (result.code && QUIET_CODES.has(result.code)) throw new Quiet(result.quiet_until ?? null);
    throw new FetchFailed(job.reason ?? "The save did not finish. Try again later.", result.code ?? null);
  }
  let response: Response;
  try { response = await makeResponse(result.items ?? []); }
  catch (error) { await client.releaseMediaOutput?.(job.id).catch(() => undefined); throw error; }
  if (!response.body) { await client.releaseMediaOutput?.(job.id).catch(() => undefined); return response; }
  const reader = response.body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) { controller.close(); await client.releaseMediaOutput?.(job.id).catch(() => undefined); }
        else controller.enqueue(next.value);
      } catch (error) { controller.error(error); await client.releaseMediaOutput?.(job.id).catch(() => undefined); }
    },
    async cancel(reason) { await reader.cancel(reason).catch(() => undefined); await client.releaseMediaOutput?.(job.id).catch(() => undefined); },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

interface FetchedEntry { id?: string; title?: string; channel_id?: string; channel?: string; upload_date?: string; duration_s?: number | null; path?: string; ext?: string; description?: string | null; thumbnail_path?: string | null; view_count?: number | null }

// ---- what Home already holds ----

function archived(sourceId: string, videoId: string): boolean {
  const row = db.select({ archive: mediaSources.archive }).from(mediaSources).where(eq(mediaSources.id, sourceId)).get();
  return row ? (JSON.parse(row.archive) as string[]).includes(videoId) : false;
}

/** True when `source` now has the video without a download: it already had it, or another follower's stored copy was shared. */
function takeHeld(source: SourceRow, videoId: string): boolean {
  const followIds = new Set(liveFollowRows().map((row) => row.id));
  const held = db.select().from(mediaItems).where(and(eq(mediaItems.externalId, videoId), isNull(mediaItems.deletedAt))).all().filter((row) => row.locFileId && (row.sourceId === source.id || followIds.has(row.sourceId)));
  if (held.some((row) => row.sourceId === source.id)) return true;
  const other = held[0];
  if (!other) return false;
  const item = MediaItem.parse({ ...itemFromRow(other), id: newMediaItemId(), source_id: source.id, added_at: now(), created_at: now(), hlc: nextHlc(), provenance: source.provenance });
  db.insert(mediaItems).values(itemToRow(item)).run();
  return true;
}

function isoDate(value: string | undefined | null): string | null {
  if (!value) return null;
  const date = new Date(/^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}` : value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function ingest(source: SourceRow, follower: PersonRow, entry: FetchedEntry, personInitiated: boolean): Promise<void> {
  const current = currentFollow(source.id);
  if (!current || current.paused) return;
  if (!entry.id || !VIDEO_ID.test(entry.id) || archived(source.id, entry.id) || takeHeld(source, entry.id)) return;
  if (!entry.path) throw new Error("Home could not find the saved video file. Try saving it again.");
  const file = await createFetchedFileFromPath(follower, { mediaType: entry.ext === "webm" ? "video/webm" : "video/mp4", mediaSourceId: source.id, note: personInitiated ? "youtube:manual" : "youtube:auto" }, entry.path);
  if (!file.ok) throw new Error(file.error);
  const title = entry.title?.trim() || "Saved video";
  const item = MediaItem.parse({
    id: newMediaItemId(), kind: "video", title, subtitle: entry.channel ?? null, description: entry.description?.slice(0, 5000) || null, source_id: source.id, location: { file_id: file.value.id },
    media_type: file.value.media_type, size: file.value.size, duration_s: entry.duration_s && entry.duration_s > 0 ? entry.duration_s : null, playable: "original", locator_kind: "none",
    external: { extractor: "youtube", id: entry.id, url: videoUrl(entry.id), channel_id: entry.channel_id ?? null, channel_name: entry.channel ?? null, published_at: isoDate(entry.upload_date) },
    advisory: { explicit: false, source: "platform" }, band_ok: bandOkAtIngest({ explicit: false, title, also: [entry.channel ?? ""] }).band,
    added_at: now(), created_at: now(), hlc: nextHlc(), provenance: source.provenance,
  });
  db.insert(mediaItems).values(itemToRow(item)).run();
  rememberViews("youtube", entry.id, entry.view_count);
  // Kept with the saved copy, not in the picture cache, so it survives the video being removed upstream.
  await keepYouTubePicture(entry.id, entry.thumbnail_path);
  enqueue(() => autoTranscript(follower, item.id));
  nameFor(source, follower, source.kind === "channel" ? entry.channel : title);
}

/** A source's label is shown without the item checks (GET /api/media/sources), so a child's or teen's source never takes a title. */
function nameFor(source: SourceRow, follower: PersonRow, title: string | null | undefined): void {
  if (title && isAdultBand(audienceBand(follower)) && source.label === DEFAULT_LABEL[source.kind as "link" | "channel"]) nameSource(source, title, null);
}

/** A channel is stored by its id once known: that is the form the approved list reads (webWatch.ts). */
function nameSource(source: SourceRow, label: string | undefined, channelId: string | null): void {
  const url = source.kind === "channel" && channelId && CHANNEL_ID.test(channelId) ? `https://www.youtube.com/channel/${channelId}` : null;
  if (!label && !url) return;
  db.update(mediaSources).set({ ...(label ? { label } : {}), ...(url ? { url } : {}), hlc: nextHlc() }).where(eq(mediaSources.id, source.id)).run();
}

/** Until when YouTube asked to be left alone, or null. One home address, so every follow waits, removed ones included. */
function restingUntil(): string | null {
  const rows = db.select({ until: mediaSources.backoffUntil }).from(mediaSources).where(and(inArray(mediaSources.kind, ["link", "channel"]), eq(mediaSources.lastStatus, "quiet"))).all();
  return rows.map((row) => row.until).filter((until): until is string => !!until && Date.parse(until) > Date.now()).sort().pop() ?? null;
}

// ---- checks ----

type Listing = { ids: Array<{ id: string; title?: string; published: string | null; short?: boolean }>; channelId: string | null; title: string | null };
type Rules = { save: "none" | "video" | "audio"; max_per_check: number; cutoff_date: string | null; quality_max_height: number | null; min_duration_s: number | null; max_duration_s: number | null; skip_shorts: boolean; keep_latest: number | null; remove_watched: boolean };

const rulesOf = (source: SourceRow): Rules => MediaSourceSchema.shape.auto.parse({ ...autoDefaults, ...(JSON.parse(source.auto) as object) }) as unknown as Rules;
const qualityOf = (rules: Rules): string => String([1080, 720, 480, 360].find((step) => step <= (rules.quality_max_height ?? 1080)) ?? 360);
const videoUrl = (id: string): string => `https://www.youtube.com/watch?v=${id}`;

const backgroundRequests: number[] = [];
// The Stack's limiter is the wall; Home counts its own background reads too, so it stops before sending one.
const BACKGROUND_CAP: number = serviceWall.services.youtube.daily_cap_background;
function backgroundCapReached(): boolean {
  const cutoff = Date.now() - DAY_MS;
  while (backgroundRequests[0] !== undefined && backgroundRequests[0] <= cutoff) backgroundRequests.shift();
  return backgroundRequests.length >= BACKGROUND_CAP;
}
function countBackgroundRequest(): void { backgroundRequests.push(Date.now()); }
export function __setYouTubeBackgroundUsageForTests(count: number): void {
  backgroundRequests.splice(0, backgroundRequests.length, ...Array.from({ length: Math.max(0, count) }, () => Date.now()));
}

async function autoTranscript(follower: PersonRow, itemId: string): Promise<void> {
  if (getHouseholdSettingValue("youtube.transcribe_saved") !== true) return;
  try {
    const result = await transcribeJob(follower, { item_id: itemId });
    createTranscript(follower, {
      itemId, language: result.language || "und", segments: result.segments,
      speakers: result.speakers, vocabulary: result.vocabulary,
      provenance: { engine: result.engine ?? "stack", model_id: result.model_id ?? "unknown", source_kind: "generated" },
    });
  } catch { /* Transcription is optional and never changes a successful save. */ }
}

async function saveNowChannel(source: SourceRow, follower: PersonRow, count: number): Promise<void> {
  const address = youtubeUrl(source.url ?? "", "channel");
  if (!address) throw new Error("This channel link no longer works. Remove it and follow the channel again.");
  const refusal = await stackRefusal();
  if (refusal) throw new Error(refusal);
  const client = getStackClient();
  if (!client.youtubeFeed) throw new Error("The AI engine needs an update before Home can save videos.");
  const feed = await client.youtubeFeed({ channel: address.url });
  nameSource(source, undefined, feed.channel_id);
  nameFor(source, follower, feed.channel_title);
  let saved = 0;
  for (const item of feed.items) {
    const current = currentFollow(source.id);
    if (!current || current.paused || saved >= count || turnedOff()) break;
    if (!VIDEO_ID.test(item.id) || archived(source.id, item.id) || takeHeld(current, item.id)) continue;
    await mediaFetch({ url: videoUrl(item.id), kind: "video", quality: qualityOf(rulesOf(current)), ...(rulesOf(current).save === "audio" ? { audio_only: true } : {}), playlist: false, person_initiated: true }, async (entries) => {
      if (currentFollow(source.id)?.paused) return;
      const entry = entries.find((candidate) => candidate.id === item.id);
      if (entry) { await ingest(currentFollow(source.id)!, follower, entry, true); saved++; }
    }, source.id);
  }
  const live = currentFollow(source.id);
  if (live) { tidyFollow(live, follower); db.update(mediaSources).set({ lastStatus: "ok", lastCheckedAt: now(), failures: 0, hlc: nextHlc() }).where(eq(mediaSources.id, live.id)).run(); }
}

async function catchUpChannel(source: SourceRow, follower: PersonRow, count: number): Promise<void> {
  if (backgroundCapReached()) return;
  const address = youtubeUrl(source.url ?? "", "channel");
  if (!address) throw new Error("This channel link no longer works. Remove it and follow the channel again.");
  const refusal = await stackRefusal();
  if (refusal) throw new Error(refusal);
  const rules = rulesOf(source);
  countBackgroundRequest();
  await mediaFetch({ url: `${address.url}/videos`, kind: "video", quality: qualityOf(rules), ...(rules.save === "audio" ? { audio_only: true } : {}), playlist: true, max_items: count, archive_key: source.id, person_initiated: false }, async (entries) => {
    for (const entry of entries.slice(0, count)) {
      const current = currentFollow(source.id);
      if (!current || current.paused) break;
      await ingest(current, follower, entry, false);
    }
  });
}

async function saveLink(source: SourceRow, follower: PersonRow): Promise<void> {
  const link = youtubeUrl(source.url ?? "", "link");
  if (!link?.id || archived(source.id, link.id) || takeHeld(source, link.id)) return;
  const refusal = await stackRefusal();
  if (refusal) throw new Error(refusal);
  await mediaFetch({ url: link.url, kind: "video", quality: qualityOf(rulesOf(source)), ...(rulesOf(source).save === "audio" ? { audio_only: true } : {}), playlist: false, person_initiated: true }, async (entries) => {
    const entry = entries.find((candidate) => candidate.id === link.id);
    if (!entry) throw new Error("Home could not find the saved video file. Try saving it again.");
    await ingest(source, follower, entry, true);
  }, source.id);
}

/** One channel for one follower. `listings` is shared by a run, so two followers of a channel cost one read. */
async function checkChannel(source: SourceRow, follower: PersonRow, personInitiated: boolean, listings: Map<string, Listing>): Promise<void> {
  const address = youtubeUrl(source.url ?? "", "channel");
  if (!address) throw new Error("This channel link no longer works. Remove it and follow the channel again.");
  const rules = rulesOf(source);
  const refusal = await stackRefusal();
  if (refusal) throw new Error(refusal);
  if (!personInitiated && backgroundCapReached()) return;
  let listing = listings.get(address.url);
  const client = getStackClient();
  if (!listing && client.youtubeFeed) {
    const until = restingUntil();
    if (until) throw new Quiet(until);
    try {
      if (!personInitiated) countBackgroundRequest();
      const feed = await client.youtubeFeed({ channel: address.url, ...(personInitiated ? {} : { background: true }) });
      listing = { ids: feed.items.map((item) => ({ id: item.id, title: item.title, published: item.published, short: item.short })), channelId: feed.channel_id, title: feed.channel_title };
    } catch (error) {
      let code: string | undefined;
      if (error instanceof StackError) {
        try {
          const body = JSON.parse(error.body ?? "{}") as { code?: unknown; error?: { code?: unknown } };
          code = typeof body.code === "string" ? body.code : typeof body.error?.code === "string" ? body.error.code : undefined;
        } catch { /* malformed error body is not a no_feed response */ }
      }
      if (code !== "no_feed") throw error;
    }
  }
  // Imported no-save follows may read the public listing, but never fall back to a playlist media.fetch job.
  if (!listing && rules.save === "none") return;
  // A Stack with no feed read (404): one listing-and-save job. Its per-source archive keeps it from fetching a video twice.
  if (!listing) {
    // Not shared between followers: what it returns depends on this follow's own archive and rules.
    let channelId: string | null = null;
    await mediaFetch({
      url: rules.skip_shorts ? `${address.url}/videos` : address.url, kind: "video", quality: qualityOf(rules), playlist: true, max_items: rules.max_per_check,
      archive_key: source.id, person_initiated: false,
      ...(rules.cutoff_date ? { date_after: rules.cutoff_date.replaceAll("-", "") } : {}),
      ...(rules.min_duration_s ? { min_duration_s: rules.min_duration_s } : {}),
      ...(rules.max_duration_s ? { max_duration_s: rules.max_duration_s } : {}),
    }, async (entries) => {
      for (const entry of entries.slice(0, rules.max_per_check)) {
        await ingest(source, follower, entry, personInitiated);
        channelId = entry.channel_id ?? channelId;
      }
    });
    nameSource(source, undefined, channelId);
    return;
  }
  listings.set(address.url, listing);
  nameSource(source, undefined, listing.channelId);
  nameFor(source, follower, listing.title);
  await notifyNewUploads(source, follower, listing);
  if (rules.save === "none") return;
  const inRange = listing.ids.filter((item) => VIDEO_ID.test(item.id) && !(rules.skip_shorts && item.short) && (!rules.cutoff_date || !item.published || item.published.slice(0, 10) >= rules.cutoff_date));
  // The newest few, plus every upload since the follow began: what did not fit in one check waits for the next.
  const backlog = inRange.filter((item, index) => index < rules.max_per_check || (!!item.published && item.published >= source.createdAt));
  const wanted = (rules.keep_latest ? backlog.slice(0, rules.keep_latest) : backlog).filter((item) => !archived(source.id, item.id)).filter((item) => !takeHeld(source, item.id)).slice(0, rules.max_per_check);
  let failure: unknown = null;
  for (const item of wanted) {
    if (currentFollow(source.id)?.paused || turnedOff()) return;
    if (!personInitiated && backgroundCapReached()) return;
    // The feed says which uploads are Shorts. An older engine does not, and then skipping them is a floor of a minute.
    const minimum = Math.max(rules.min_duration_s ?? 0, rules.skip_shorts && item.short === undefined ? 61 : 0);
    try {
      if (!personInitiated) countBackgroundRequest();
      await mediaFetch({ url: videoUrl(item.id), kind: "video", quality: qualityOf(rules), ...(rules.save === "audio" ? { audio_only: true } : {}), playlist: false, person_initiated: personInitiated, ...(minimum ? { min_duration_s: minimum } : {}), ...(rules.max_duration_s ? { max_duration_s: rules.max_duration_s } : {}) }, async (entries) => {
        const current = currentFollow(source.id);
        if (!current || current.paused) return;
        const entry = entries.find((candidate) => candidate.id === item.id);
        // No entry is a video a length rule left out: remembered, so it is not asked for again.
        if (entry) await ingest(current, follower, entry, personInitiated);
        else archivePath(source.id, item.id);
      }, source.id);
    } catch (error) {
      if (error instanceof Quiet || quietFrom(error)) throw error;
      // A video that cannot be had is dropped; anything else waits for the next check. Either way the others still come.
      if (error instanceof FetchFailed && (error.code === "unavailable" || error.code === "unsupported")) archivePath(source.id, item.id);
      else failure = error;
    }
  }
  if (failure) throw failure;
}

async function notifyNewUploads(source: SourceRow, follower: PersonRow, listing: Listing): Promise<void> {
  const key = `youtube.upload_seen.${source.id}`;
  const row = db.select().from(settingsValues).where(and(eq(settingsValues.scope, `person:${follower.id}`), eq(settingsValues.key, key))).get();
  const current = [...new Set(listing.ids.map((item) => item.id).filter((id) => VIDEO_ID.test(id)))];
  if (!row) {
    const updatedAt = new Date().toISOString();
    db.insert(settingsValues).values({ scope: `person:${follower.id}`, key, value: JSON.stringify(current.slice(0, 500)), hlc: "0", source: "home", updatedAt }).run();
    return;
  }
  let seen = new Set<string>(); try { const parsed = JSON.parse(row.value); if (Array.isArray(parsed)) seen = new Set(parsed.filter((id): id is string => typeof id === "string")); } catch { /* malformed state resets without notifying */ }
  const fresh = current.filter((id) => !seen.has(id));
  const updatedAt = new Date().toISOString();
  const kept = JSON.stringify([...new Set([...seen, ...current])].slice(-500));
  db.insert(settingsValues).values({ scope: `person:${follower.id}`, key, value: kept, hlc: "0", source: "home", updatedAt }).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: kept, updatedAt } }).run();
  if (!fresh.length) return;
  const videos = fresh.map((id) => webVideoLookup(id) ?? { videoId: id, channelId: listing.channelId, title: listing.ids.find((item) => item.id === id)?.title ?? "" });
  const allowed = new Set(filterWebVideos({ person: follower }, videos).map((video) => video.videoId));
  const titles = listing.ids.filter((item) => allowed.has(item.id) && fresh.includes(item.id)).map((item) => item.title).filter(Boolean);
  // A muted channel still remembers what was seen, so turning notices back on does not replay old uploads.
  if (!titles.length || !sourceNotifies("youtube", source.id)) return;
  await trigger("youtube.channel_uploads", { channel: listing.title || source.label || "A followed channel", titles: titles.length > 3 ? `${titles.slice(0, 3).join(", ")} and ${titles.length - 3} more` : titles.join(", ") }, { recipientId: follower.id, repeatKey: `${source.id}:${current.join(",")}` });
}

/** This follower's "remove watched" and "keep latest N", to Trash. Trashed ids are archived so they never come back. */
export function tidyFollow(source: SourceRow, follower: PersonRow): void {
  const rules = rulesOf(source);
  const when = (row: typeof mediaItems.$inferSelect) => itemFromRow(row).external?.published_at ?? row.addedAt;
  let kept = db.select().from(mediaItems).where(and(eq(mediaItems.sourceId, source.id), isNull(mediaItems.deletedAt))).all().sort((a, b) => String(when(b)).localeCompare(String(when(a))));
  if (rules.remove_watched) {
    for (const row of kept) if (getProgress(follower.id, row.id)?.completed) removeItem(row.id);
    kept = kept.filter((row) => !getProgress(follower.id, row.id)?.completed);
  }
  if (rules.keep_latest) for (const row of kept.slice(rules.keep_latest)) removeItem(row.id);
}

/** Apply this follow's keep rules now, not only after the next check. */
export function cleanUpFollow(actor: PersonRow, id: string): { ok: true } | Fail {
  const row = managedRow(actor, id);
  if ("ok" in row) return row;
  const follower = personById(row.ownerPersonId);
  if (follower) tidyFollow(row, follower);
  return { ok: true };
}

/** One follow, start to finish. Returns false when the whole run must stop. */
async function runOne(sourceId: string, personInitiated: boolean, listings: Map<string, Listing>): Promise<boolean> {
  const source = liveFollowRows().find((row) => row.id === sourceId);
  const follower = personById(source?.ownerPersonId ?? null);
  if (!source || !follower) return true;
  const mark = (lastStatus: "ok" | "failed" | "quiet", backoffUntil: string | null, sentence?: string) => {
    setDownloadFailure("youtube", source.id, sentence ?? null);
    db.update(mediaSources).set({ lastStatus, backoffUntil, lastCheckedAt: now(), failures: lastStatus === "ok" ? 0 : source.failures + 1, hlc: nextHlc() }).where(eq(mediaSources.id, source.id)).run();
  };
  // Held up by the switch: "quiet" is what the scheduled run retries once YouTube is back on.
  if (turnedOff()) { mark("quiet", null); return true; }
  running.add(source.id);
  try {
    if (source.kind === "channel") await checkChannel(source, follower, personInitiated, listings);
    else await saveLink(source, follower);
    tidyFollow(source, follower);
    mark(turnedOff() ? "quiet" : "ok", null);
    return true;
  } catch (error) {
    const quiet = error instanceof Quiet ? error : quietFrom(error);
    if (quiet) {
      mark("quiet", quiet.until ?? new Date(Date.now() + DAY_MS).toISOString(), quiet.message);
      return false;
    }
    // What the service or the engine said is for the log, not the page: only Home's own sentences are shown.
    // Home throws plain Errors. A schema, parse, file or engine error is a subclass or carries a code.
    const own = error instanceof Error && error.constructor === Error && !("code" in error);
    mark("failed", null, own ? (error as Error).message : source.kind === "channel" ? "Home could not check this channel. Try again later." : "Home could not save this video. Try again later.");
    return true;
  } finally {
    running.delete(source.id);
  }
}

// One job at a time, for pasted links, new follows and scheduled checks alike.
let queue: Promise<unknown> = Promise.resolve();
function enqueue(work: () => Promise<unknown>): Promise<unknown> {
  queue = trackBackgroundWork(queue.then(work).catch(() => undefined));
  return queue;
}

/** A person just added this follow. */
export function startSave(sourceId: string): void {
  waiting.add(sourceId);
  // Gone from the line means the person cancelled it.
  enqueue(async () => { if (waiting.delete(sourceId)) await runOne(sourceId, true, new Map()); });
}

let checkQueued = false;

/** The scheduler's tick: queue every channel (and every pasted link a quiet answer held up) whose interval passed, without holding the scheduler while they run. */
export function runDueYouTubeChecks(): Promise<unknown> | void {
  if (turnedOff() || !insideDownloadWindow()) return;
  if (checkQueued) return queue;
  checkQueued = true;
  return enqueue(async () => {
    try {
      const listings = new Map<string, Listing>();
      const interrupted = new Set(interruptedSources("youtube"));
      const due = liveFollowRows().filter((row) => !row.paused && (interrupted.has(row.id) || ((row.kind === "channel" || row.lastStatus === "quiet") && (!row.lastCheckedAt || Date.now() - Date.parse(row.lastCheckedAt) >= Math.max(60, row.pollMinutes) * 60_000))));
      for (const row of due) {
        if (restingUntil() || turnedOff() || !insideDownloadWindow()) return;
        if (!(await runOne(row.id, false, listings))) return;
      }
    } finally {
      checkQueued = false;
    }
  });
}
