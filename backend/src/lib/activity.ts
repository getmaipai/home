import { waitingLine } from "./waitedFor";
// ACTIVITY-PAGE-01 (PRO-LOOK-01 sections 20 to 25; RULES.md S6 "One job's progress" and the Activity row): the viewer's own jobs across
// apps as one list, read from the job records that already exist (picture_jobs, video_jobs, music_jobs and the unified jobs table). No new
// table, no new poller. Rule 6a: only the viewer's own rows, an admin included. A locked or adult-only item is left out entirely (the same
// lock checks as the Library), so this list never names one. A child's titles are the child-safe label, never the prompt.
import { isOpen, listErrands, listVisibleErrands } from "@/lib/errands/errand";
import { isAdultRole } from "@/lib/audience";
import { plainPrompt } from "@/lib/pictures/quality";
import { and, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { activityDismissals, attachments, conversations, musicJobs, people, pictureJobs, videoJobs } from "@/db/schema";
import { speakerAgeBand } from "@/lib/ageBand";
import { jobQueueCopy, plainStageLabel, type JobQueueAudience } from "@/lib/jobQueueCopy";
import { listJobsForViewer } from "@/lib/jobs";
import { lockItemOfProvenance, lockState } from "@/lib/adultLock";
import { getPictureJob } from "@/lib/pictures/jobStore";
import { pictureJobLockState } from "@/lib/pictures/lock";
import { getVideoJobFor } from "@/lib/videos/jobs";
import { liveCardFields } from "@/lib/genLive";
import { phaseLabel } from "@/lib/videos/phaseLabel";
import { videoJobLockState } from "@/lib/videos/lock";
import { musicJobLockState } from "@/lib/music/lock";
import { dropMusicJob, getMusicJobFor } from "@/lib/music/store";
import type { MusicJob } from "@/lib/music/types";
import { getPersonSettingValue, readLayerRow, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { listFilmRunsInStates } from "@/lib/films/store";
import { filmShotJobIds } from "@/lib/films/progressStore";
import { LIVE_PERSONA_IDS } from "@/lib/personaIds";
import { resolvePersona } from "@/lib/persona";
import { approvalInboxOrder } from "@/lib/approvalInboxOrder";

/** The five states of the one status card (section 20): WAITING, MAKING NOW, DONE, NEEDS A LOOK, COULD NOT FINISH. */
export type ActivityState = "waiting" | "making" | "done" | "attention" | "failed";
export type ActivitySource = "picture" | "video" | "song" | "job";

export interface ActivityItem {
  id: string;
  source: ActivitySource;
  kind?: string;
  state: ActivityState;
  /** The person's own prompt or title in one line; a child gets the child-safe label. */
  title: string;
  /** One muted line: the waiting line, the stage, or the failure with its next step. Null when there is nothing to add. */
  line: string | null;
  /** 0 to 100 while making and a figure is known, else null. */
  percent: number | null;
  /** About how many minutes a job of this kind usually takes, for a making job with no percent yet. */
  typicalMinutes: number | null;
  /** Where Open goes: the result, or the app's own page. */
  href: string | null;
  /** A finished picture, clip, or song with a cover: its Library thumbnail; absent otherwise. */
  thumbnailUrl?: string | null;
  /** True for a song row that is a sound effect (request.sound), so the progress strip says sound, not song. */
  isSound?: boolean;
  /** Epoch-ish ISO time of the last change (what the list sorts and groups by). */
  at: string;
  companion: { name: string; companion_id: string } | null;
  /** HOME-02: a task started for the family, shown with a Family badge to each adult it concerns. */
  family?: boolean;
  /** HOME-02: for a household task another adult started, that adult's display name; absent on the starter's own row and on every other kind. */
  startedBy?: string;
  /** STEER-02: for a question waiting on the person, "Waiting 3 hours", worked out here from when it was asked. */
  waited?: string;
}

export type ActivityDot = "none" | "running" | "attention" | "finished";

export interface ActivityList {
  items: ActivityItem[];
  /** When the person last opened the Activity page (ISO), or null. */
  seenAt: string | null;
  dot: ActivityDot;
}

export const ACTIVITY_SEEN_KEY = "ui.activity_seen_at";
const WINDOW_MS = 30 * 24 * 3_600_000;
const PER_SOURCE_LIMIT = 60;

const audienceOf = (actor: PersonRow): JobQueueAudience => (speakerAgeBand(actor, new Date()) === "child" ? "child" : "adult");

function oneLine(text: string, max = 90): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

const CHILD_LABEL: Record<Exclude<ActivitySource, "job">, string> = { picture: "A picture", video: "A video", song: "A song" };
const CHILD_FAILED_LINE = "That did not work. Try again, or ask a grown-up to help.";
const TYPICAL_MINUTES: Record<Exclude<ActivitySource, "job">, number> = { picture: 1, video: 3, song: 2 };

function titleFor(actor: PersonRow, source: Exclude<ActivitySource, "job">, text: string, fallback: string): string {
  if (audienceOf(actor) === "child") return CHILD_LABEL[source];
  return oneLine(text) || fallback;
}

function percentOf(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.max(1, Math.min(99, Math.round(value)));
}

function recent(at: string): boolean {
  const time = Date.parse(at);
  return Number.isFinite(time) && Date.now() - time <= WINDOW_MS;
}

function fileIsLive(actor: PersonRow, fileId: string): boolean {
  const row = db.select({ deletedAt: attachments.deletedAt, owner: attachments.ownerPersonId }).from(attachments).where(eq(attachments.id, fileId)).get();
  return !!row && row.deletedAt === null && row.owner === actor.id;
}

/** STATUS-CARD-ONE-01: the live preview of a clip or picture being made, for the one status card's picture (an adult's own screen only, like the Create page). */
const livePreview = (audience: JobQueueAudience, kind: "videos" | "pictures", id: string): string | null =>
  audience === "child" ? null : liveCardFields(id, (version) => `/api/${kind}/jobs/${encodeURIComponent(id)}/preview?v=${version}`).preview_url;

function fileIsOpenFor(actor: PersonRow, fileId: string): boolean {
  const row = db.select({ owner: attachments.ownerPersonId, provenance: attachments.provenance }).from(attachments).where(eq(attachments.id, fileId)).get();
  const item = row ? lockItemOfProvenance(row.owner, row.provenance) : null;
  return lockState(item, actor) === "open";
}

export function pictureActivityItem(actor: PersonRow, job: NonNullable<ReturnType<typeof getPictureJob>>): ActivityItem | null {
  const audience = audienceOf(actor);
  if (job.state === "cancelled" || pictureJobLockState(actor, job) !== "open") return null;
  const href = job.conversationId ? `/chat?conversation=${encodeURIComponent(job.conversationId)}` : "/files";
  const title = titleFor(actor, "picture", plainPrompt(job.prompt), "A picture");
  const base = { id: `picture:${job.id}`, source: "picture" as const, title, at: job.updatedAt, href, companion: null };
  if (job.state === "queued") return { ...base, state: "waiting", line: jobQueueCopy("queued", "queue", job.position, null, audience), percent: null, typicalMinutes: null };
  if (job.state === "running") return { ...base, state: "making", line: plainStageLabel(job.phase, audience) ?? "Making your picture.", percent: percentOf(job.percent), typicalMinutes: TYPICAL_MINUTES.picture, thumbnailUrl: livePreview(audience, "pictures", job.id) };
  if (job.state === "failed") return { ...base, state: "failed", line: audience === "child" ? CHILD_FAILED_LINE : job.error ?? "The picture did not finish. Try again.", percent: null, typicalMinutes: null };
  return { ...base, state: "done", line: audience === "child" ? null : job.request.wordsNote ?? null, percent: null, typicalMinutes: null, thumbnailUrl: job.files[0] ? `/api/files/${job.files[0].id}/thumb?w=320` : null };
}

function pictureItems(actor: PersonRow, only?: string[]): ActivityItem[] {
  const ids = only?.map((id) => ({ id })) ?? db.select({ id: pictureJobs.id }).from(pictureJobs)
    .where(and(eq(pictureJobs.personId, actor.id), isNull(pictureJobs.purpose))).orderBy(desc(pictureJobs.updatedAt)).limit(PER_SOURCE_LIMIT).all();
  const out: ActivityItem[] = [];
  for (const { id } of ids) {
    const job = getPictureJob(actor, id);
    if (!job || job.purpose || !(only || recent(job.updatedAt))) continue;
    const item = pictureActivityItem(actor, job);
    if (item) out.push(item);
  }
  return out;
}

function videoItems(actor: PersonRow, only?: string[]): ActivityItem[] {
  const audience = audienceOf(actor);
  const ids = only?.map((id) => ({ id })) ?? db.select({ id: videoJobs.id }).from(videoJobs).where(eq(videoJobs.personId, actor.id)).orderBy(desc(videoJobs.updatedAt)).limit(PER_SOURCE_LIMIT).all();
  const out: ActivityItem[] = [];
  // VF-FILMDOCK-01: while a film runs, its shot clips are part of the film's own row (`filmItems`), not separate "Making a video" rows.
  const foldedIntoFilm = new Set(listFilmRunsInStates(["planning", "running"]).filter((run) => run.person_id === actor.id && !run.parent_id).flatMap((run) => filmShotJobIds(run.id)));
  for (const { id } of ids) {
    if (foldedIntoFilm.has(id)) continue;
    const job = getVideoJobFor(actor, id);
    if (!job || job.state === "cancelled" || !(only || recent(job.updatedAt))) continue;
    if (videoJobLockState(actor, job) !== "open") continue;
    // A finished clip whose Library file is gone is not a result (the Create feed drops it the same way).
    if (job.state === "done" && (!job.files[0] || !fileIsLive(actor, job.files[0].id))) continue;
    const href = job.conversationId ? `/chat?conversation=${encodeURIComponent(job.conversationId)}` : "/apps/video/create";
    const title = job.request.refProgress ? "Video from your pictures" : titleFor(actor, "video", job.prompt, "A video");
    const base = { id: `video:${job.id}`, source: "video" as const, title, at: job.updatedAt, href, companion: null };
    if (job.state === "queued") out.push({ ...base, state: "waiting", line: phaseLabel(job, audience), percent: null, typicalMinutes: null });
    else if (job.state === "running") out.push({ ...base, state: "making", line: phaseLabel(job, audience), percent: percentOf(job.percent), typicalMinutes: TYPICAL_MINUTES.video, thumbnailUrl: livePreview(audience, "videos", job.id) });
    else if (job.state === "failed") out.push({ ...base, state: "failed", line: audience === "child" ? CHILD_FAILED_LINE : job.error ?? "The video did not finish. Try again.", percent: null, typicalMinutes: null });
    else out.push({ ...base, state: "done", line: null, percent: null, typicalMinutes: null, thumbnailUrl: job.files[0]?.poster_id ? `/api/files/${job.files[0].poster_id}/thumb?w=320` : null });
  }
  return out;
}

function songItems(actor: PersonRow, only?: string[]): ActivityItem[] {
  const audience = audienceOf(actor);
  const rows = db.select().from(musicJobs).where(and(eq(musicJobs.personId, actor.id), only ? inArray(musicJobs.id, only) : undefined, inArray(musicJobs.task, ["text2music", "cover", "repaint", "extend", "remake", "variation", "effect", "stems"]))).orderBy(desc(musicJobs.updatedAt)).limit(only ? only.length : PER_SOURCE_LIMIT).all();
  const out: ActivityItem[] = [];
  for (const row of rows) {
    if (row.state === "cancelled" || !(only || recent(row.updatedAt))) continue;
    const job = getMusicJobFor(actor, row.id);
    if (job && musicJobLockState(job, actor) !== "open") continue;
    if (row.fileId && !fileIsOpenFor(actor, row.fileId)) continue;
    let request: { title?: string; description?: string; sound?: unknown; speech?: unknown; score?: unknown } = {};
    try { request = JSON.parse(row.request) as typeof request; } catch { request = {}; }
    // A sound is a text2music job with `request.sound`; an edit or stem split is its own row. Each says what it is (MUSIC-PORT-01 MP-01).
    const noun = request.score ? "score" : request.speech ? "speech" : request.sound ? "sound" : row.task === "stems" ? "stems" : row.task === "text2music" ? "song" : "song edit";
    const title = noun === "score" ? "A song score" : noun === "speech" ? "A speech recording" : titleFor(actor, "song", request.title ?? request.description ?? "", noun === "sound" ? "A sound" : noun === "stems" ? "Song stems" : noun === "song edit" ? "A song edit" : "A song");
    const base = { id: `song:${row.id}`, source: "song" as const, title, at: row.updatedAt, href: noun === "speech" ? "/apps/audio/voices" : `/apps/audio/create?song=${encodeURIComponent(row.id)}`, companion: null, ...(noun === "sound" ? { isSound: true } : {}) };
    if (row.state === "queued") out.push({ ...base, state: "waiting", line: jobQueueCopy("queued", "queue", row.position, null, audience), percent: null, typicalMinutes: null });
    else if (row.state === "running") out.push({ ...base, state: "making", line: plainStageLabel(row.stage, audience) ?? `Making your ${noun}.`, percent: percentOf(row.progress * 100), typicalMinutes: TYPICAL_MINUTES.song });
    else if (row.state === "failed") out.push({ ...base, state: "failed", line: audience === "child" ? CHILD_FAILED_LINE : row.errorLine ?? `The ${noun} did not finish. Open it to try again.`, percent: null, typicalMinutes: null });
    else out.push({ ...base, state: "done", line: null, percent: null, typicalMinutes: null, thumbnailUrl: row.coverFileId && row.fileId ? `/api/files/${row.fileId}/thumb?w=320` : null });
  }
  return out;
}

const OTHER_JOB_KINDS = new Set(["backup", "import", "chat_plan", "approval", "chat_ask", "picture_edit"]);

/** The rest of the viewer's own work from the unified job list (a backup, a chat plan, a question waiting on them). Already per viewer; only
 * their own rows with a state and a title come through, never a row about someone else and never a reminder or routine. */
function otherItems(actor: PersonRow): ActivityItem[] {
  const out: ActivityItem[] = [];
  const ownJobs = listJobsForViewer(actor);
  const orderedAsks = approvalInboxOrder(ownJobs.filter((row) => row.kind === "chat_ask") as Array<{ id: string; actorId?: string; expiresAt?: string; conversationId?: string } & Record<string, unknown>>, actor.id, Date.now(), (row) => {
    const conversationId = row.conversationId;
    if (!conversationId) return undefined;
    return db.select({ personId: conversations.personId }).from(conversations).where(eq(conversations.id, conversationId)).get()?.personId ?? undefined;
  });
  const orderedAskIds = new Map(orderedAsks.map((row, index) => [String(row.id), index]));
  for (const row of ownJobs) {
    const kind = String(row.kind ?? "");
    if (!OTHER_JOB_KINDS.has(kind) || row.forPersonName !== undefined || typeof row.title !== "string" || typeof row.state !== "string") continue;
    if (row.forPerson !== undefined && row.forPerson !== null && row.forPerson !== actor.id) continue;
    const at = String(row.updatedAt ?? row.createdAt ?? "");
    if (!recent(at)) continue;
    const state: ActivityState | null = row.state === "waiting_for_you" ? "attention" : row.state === "queued" ? "waiting" : row.state === "running" || row.state === "paused" ? "making" : row.state === "done" ? "done" : row.state === "failed" ? "failed" : null;
    if (!state) continue;
    const conversationId = typeof row.conversationId === "string" ? row.conversationId : null;
    // A Studio picture edit opens back in the Studio (its result ref); the title is the plain label, never the person's words.
    const href = conversationId ? `/chat?conversation=${encodeURIComponent(conversationId)}` : kind === "backup" || kind === "import" ? "/backups" : kind === "picture_edit" && typeof row.resultRef === "string" ? row.resultRef : null;
    const line = state === "attention" ? "This is waiting for your answer." : state === "failed" ? "It did not finish. Open it to try again." : null;
    if (kind === "chat_ask" && !orderedAskIds.has(String(row.id))) continue;
    out.push({ id: `job:${String(row.id)}`, source: "job", kind, state: kind === "chat_ask" ? "waiting" : state, title: oneLine(row.title), line: kind === "chat_ask" && typeof row.prompt === "string" ? oneLine(row.prompt, 300) : line, percent: null, typicalMinutes: null, href, at, companion: null, ...(kind === "chat_ask" && conversationId ? { ...(waitingLine(at) ? { waited: waitingLine(at)! } : {}), conversationId, turnId: typeof row.turnId === "string" ? row.turnId : undefined, expiresAt: typeof row.expiresAt === "string" ? row.expiresAt : undefined } : {}) });
  }
  out.sort((a, b) => a.kind === "chat_ask" && b.kind === "chat_ask" ? (orderedAskIds.get(a.id.slice(4)) ?? 0) - (orderedAskIds.get(b.id.slice(4)) ?? 0) : 0);
  return out;
}

/** FILM-PAGE-01: the person's own films (the Film maker page) as one row each: planning, making (with its step count), waiting for their keep or skip, done or failed. */
function filmItems(actor: PersonRow): ActivityItem[] {
  const out: ActivityItem[] = [];
  for (const run of listFilmRunsInStates(["planning", "waiting_for_go", "running", "done", "failed", "cancelled"])) {
    if (run.person_id !== actor.id || run.parent_id || !recent(run.updated_at)) continue;
    if (run.state === "cancelled" && !(run.plan && run.production_id)) continue; // FILM-CANCEL-01: only a stopped film that can carry on is listed
    const state: ActivityState = run.state === "done" ? "done" : run.state === "failed" ? "failed" : run.state === "waiting_for_go" ? "attention" : run.state === "cancelled" ? "waiting" : "making"; // a stopped film waits for its Resume: never Failed, and no bell dot
    const line = run.state === "cancelled" ? "Stopped. The shots already made are kept. Press Resume to carry on." : run.state === "planning" ? "Planning the shots." : run.state === "waiting_for_go" ? "Your shot list is waiting for you." : run.state === "failed" ? "It did not finish. Open it to try again." : run.state === "running" ? `${run.stage ?? "Working"}, step ${Math.min(run.done_steps, run.total_steps)} of ${run.total_steps}.` : null;
    out.push({ id: `film:${run.id}`, source: "job", state, title: oneLine(run.plan?.title ?? run.idea), line, percent: run.state === "running" && run.total_steps > 0 ? percentOf(Math.round((run.done_steps / run.total_steps) * 100)) : null, typicalMinutes: null, href: run.state === "running" ? "/apps/video/film-render" : "/apps/video/film-maker", at: run.updated_at, companion: null });
  }
  return out;
}

/** The dot an Activity entry carries (section 25): needs a look wins, then finished and unopened, then running; no number. */
export function activityDot(items: readonly ActivityItem[], seenAt: string | null): ActivityDot {
  const seen = seenAt ? Date.parse(seenAt) : 0;
  const unseen = (item: ActivityItem) => Date.parse(item.at) > seen;
  if (items.some((item) => item.state === "attention" || (item.state === "failed" && unseen(item)))) return "attention";
  if (items.some((item) => item.state === "done" && unseen(item))) return "finished";
  if (items.some((item) => item.state === "waiting" || item.state === "making")) return "running";
  return "none";
}

/** The registry key `ui.activity_seen_at` (a text setting, person scope), read through the settings API like `ui.home_order`.
 * A value an older build stored as a JSON string in the same row is read once and rewritten as the plain registry value. */
export function activitySeenAt(actor: PersonRow): string | null {
  const valid = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
  const current = getPersonSettingValue(actor, ACTIVITY_SEEN_KEY);
  if (valid(current)) return current;
  const legacy = readLayerRow(actor.id, ACTIVITY_SEEN_KEY);
  if (!legacy) return null;
  try {
    const value: unknown = JSON.parse(legacy);
    if (!valid(value)) return null;
    setValue(actor, `person:${actor.id}`, ACTIVITY_SEEN_KEY, value);
    return value;
  } catch { return null; }
}

/** The person opened the Activity page: everything finished so far stops counting as unopened. */
export function markActivitySeen(actor: PersonRow, now = new Date()): string {
  const at = now.toISOString();
  setValue(actor, `person:${actor.id}`, ACTIVITY_SEEN_KEY, at);
  return at;
}

/** ACTIVITY-CLEAR-01: the row keys this person cleared from their own list. */
function dismissedKeys(actor: PersonRow): Set<string> {
  return new Set(db.select({ key: activityDismissals.rowKey }).from(activityDismissals).where(eq(activityDismissals.personId, actor.id)).all().map((row) => row.key));
}

function starterName(personId: string): { startedBy?: string } {
  const name = db.select({ name: people.displayName }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get()?.name;
  return name ? { startedBy: name } : {};
}

/** ERRAND-01: the person's open errands; pause and cancel are on the Errands screen the row opens. HOME-02: and the household ones they may read,
 * with the Family mark. Only an adult is asked to answer: a child reading a family task sees it running, never as needing a look. */
function errandItems(actor: PersonRow, shared = true): ActivityItem[] {
  const adult = isAdultRole(actor.role);
  return (shared ? listVisibleErrands(actor.id) : listErrands(actor.id)).filter((row) => isOpen(row.status)).map((row) => ({
    id: `errand:${row.id}`, source: "job" as const, state: row.status === "waiting" && adult ? "attention" as const : row.status === "paused" ? "waiting" as const : "making" as const,
    title: oneLine(row.goal), line: row.status === "waiting" && adult ? "This is waiting for your answer." : row.status === "paused" ? "Paused." : null,
    percent: null, typicalMinutes: null, href: `/activity/tasks/${encodeURIComponent(row.id)}`, at: row.updatedAt,
    companion: row.companionId && LIVE_PERSONA_IDS.has(row.companionId) && row.personId === actor.id ? { name: resolvePersona(row.companionId).display_name, companion_id: row.companionId } : null,
    ...(row.visibility !== "private" ? { family: true } : {}),
    ...(row.visibility !== "private" && row.personId !== actor.id ? starterName(row.personId) : {}),
  }));
}

function allItems(actor: PersonRow, shared = true): ActivityItem[] {
  return [...pictureItems(actor), ...videoItems(actor), ...songItems(actor), ...otherItems(actor), ...filmItems(actor), ...errandItems(actor, shared)].sort((a, b) => b.at.localeCompare(a.at));
}

/** PREP-29: the rows for exactly these media jobs, however old, under the same lock and child rules. */
export function activityItemsFor(actor: PersonRow, ids: { picture?: string[]; video?: string[]; song?: string[] }): ActivityItem[] {
  return [...(ids.picture?.length ? pictureItems(actor, ids.picture) : []), ...(ids.video?.length ? videoItems(actor, ids.video) : []), ...(ids.song?.length ? songItems(actor, ids.song) : [])];
}

/** PREP-29: one of the viewer's own rows by its id, cleared from the list or not, under the same lock and child rules. */
export function activityItem(actor: PersonRow, id: string): ActivityItem | null {
  const [source, key] = id.split(":");
  if (key && (source === "picture" || source === "video" || source === "song")) return activityItemsFor(actor, { [source]: [key] })[0] ?? null;
  return allItems(actor).find((item) => item.id === id) ?? null;
}

/** The viewer's own work, newest change first, without the rows they cleared. */
export function activityForViewer(actor: PersonRow): ActivityList {
  const hidden = dismissedKeys(actor);
  const items = allItems(actor).filter((item) => !hidden.has(item.id));
  const seenAt = activitySeenAt(actor);
  return { items, seenAt, dot: activityDot(items, seenAt) };
}

/** Counts only current visible job states for household members other than the viewer. */
export function householdActivityForViewer(actor: PersonRow): Array<{ person: string; running: number; waiting: number; failed: number }> {
  return db.select().from(people).all().filter((person) => person.id !== actor.id && person.deletedAt === null).flatMap((person) => {
    const items = allItems(person, false);
    const counts = { person: person.displayName, running: 0, waiting: 0, failed: 0 };
    for (const item of items) {
      if (item.state === "making") counts.running++;
      else if (item.state === "waiting") counts.waiting++;
      else if (item.state === "failed") counts.failed++;
    }
    return counts.running + counts.waiting + counts.failed > 0 ? [counts] : [];
  });
}

/** Only a finished row can be cleared: done, could not finish, or needs a look. Waiting and making rows never are. */
export const isClearable = (item: ActivityItem): boolean => item.state === "done" || item.state === "failed" || item.state === "attention";

const DISMISSAL_KEEP_MS = 60 * 24 * 3_600_000;

/** Hide finished rows from this person's Activity list only. Names a key (or `all`); a key that is not one of the person's own visible
 * finished rows is ignored, so nothing about another person's work or a locked item is stored. Failed ("could not finish") and stopped
 * (cancelled) job records are removed for good: the cleared failed or stopped rows are deleted, and clearing all also drops the person's
 * stopped records the list never shows. Done and making rows keep their job record, and files are never touched. */
export function clearActivity(actor: PersonRow, request: { keys?: string[]; all?: boolean }, now = new Date()): ActivityList {
  const hidden = dismissedKeys(actor);
  const wanted = request.all ? null : new Set(request.keys ?? []);
  const keys = allItems(actor).filter((item) => isClearable(item) && !hidden.has(item.id) && (wanted === null || wanted.has(item.id))).map((item) => item.id);
  const at = now.toISOString();
  if (keys.length) db.insert(activityDismissals).values(keys.map((rowKey) => ({ personId: actor.id, rowKey, dismissedAt: at }))).onConflictDoNothing().run();
  // A cleared key only matters while its job can still be listed (30 days), so old ones are dropped.
  db.delete(activityDismissals).where(and(eq(activityDismissals.personId, actor.id), lt(activityDismissals.dismissedAt, new Date(now.getTime() - DISMISSAL_KEEP_MS).toISOString()))).run();
  // ACTIVITY-CLEAR-02: a cleared failed or stopped row loses its job record too, this person's only and only in those two states.
  const dead = (table: typeof pictureJobs | typeof videoJobs, id: string) =>
    db.delete(table).where(and(eq(table.id, id), eq(table.personId, actor.id), inArray(table.state, ["failed", "cancelled"]))).run();
  const deadMusic = (id: string) => {
    const job = getMusicJobFor(actor, id);
    if (job && (job.state === "failed" || job.state === "cancelled")) {
      dropMusicJob(job);
      db.delete(musicJobs).where(and(eq(musicJobs.id, id), eq(musicJobs.personId, actor.id), eq(musicJobs.state, job.state))).run();
    }
  };
  for (const key of keys) {
    const id = key.slice(key.indexOf(":") + 1);
    if (key.startsWith("picture:")) dead(pictureJobs, id);
    else if (key.startsWith("video:")) dead(videoJobs, id);
    else if (key.startsWith("song:")) deadMusic(id);
  }
  if (request.all) {
    // Stopped records never appear in the list, so a clear-all is the only place they get removed; done and running ones stay.
    const stopped = (table: typeof pictureJobs | typeof videoJobs) => db.delete(table).where(and(eq(table.personId, actor.id), eq(table.state, "cancelled"))).run();
    stopped(pictureJobs);
    stopped(videoJobs);
    const stoppedMusic = db.select().from(musicJobs).where(and(eq(musicJobs.personId, actor.id), eq(musicJobs.state, "cancelled"))).all();
    for (const row of stoppedMusic) dropMusicJob(row as unknown as MusicJob);
    if (stoppedMusic.length) db.delete(musicJobs).where(and(eq(musicJobs.personId, actor.id), eq(musicJobs.state, "cancelled"))).run();
  }
  return activityForViewer(actor);
}

/** The viewer's own pictures, clips and songs that are waiting or being made, as rows of the unified job list (`GET /api/jobs`). This is how the
 * progress strip (`InstallDock`) learns about them without a second poll: the strip already reads that list. Each row is the viewer's own; a
 * stop is not offered here (the producers own their cancel routes). */
export function activeGenerationRows(actor: PersonRow): Record<string, unknown>[] {
  // REFVIDEO-STEPS-01: a video made from pictures shows its two steps on its own chat card, so the strip and the dock do not repeat it (the Activity page still lists it).
  const ownCard = (item: ActivityItem) => item.source === "video" && Boolean(getVideoJobFor(actor, item.id.slice("video:".length))?.request.refProgress);
  const items = [...pictureItems(actor), ...videoItems(actor), ...songItems(actor)].filter((item) => !ownCard(item));
  return items.filter((item) => item.state === "waiting" || item.state === "making").map((item) => ({
    id: item.id, kind: item.source, startedBy: actor.id, forPerson: actor.id, title: item.title, state: item.state === "waiting" ? "queued" : "running",
    progress: { percent: item.percent ?? 0, ...(item.line ? { line: item.line } : {}) }, createdAt: item.at, updatedAt: item.at, actions: [], ...(item.isSound ? { provenance: { sound: true } } : {}),
  }));
}
