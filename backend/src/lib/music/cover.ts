import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { musicJobs } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { listVersions } from "@/lib/imageEdit";
import { routeAudience } from "@/lib/pictures/audience";
import { musicViewDenial } from "./policy";
import { adultStylesAllowed, pictureDenial, refusePrompt } from "@/lib/pictures/policy";
import { CHILD_NEGATIVE_PROMPT, forceCartoon, laneOf } from "@/lib/pictures/lane";
import { pictureEngineReady } from "@/lib/pictures/ready";
import { startPictureJob, getPictureJob, type PictureJob } from "@/lib/pictures/jobs";
import { getMusicJobFor, saveMusicJob } from "./store";
import type { MusicJob, MusicRequest } from "./types";
import { musicJobLockState } from "./lock";
import { StackMusicError } from "./stack";
import type { PersonRow } from "@/types";

export function coverPromptFor(request: MusicRequest): string {
  if (request.sound) {
    // A sound's cover describes the sound only: the model wording and the loop note are dropped, never the title or lyrics.
    let what = request.description.trim();
    if (what.startsWith("sound effect, no melody, no singing: ")) what = what.slice("sound effect, no melody, no singing: ".length).trim();
    if (what.endsWith(", seamless loop")) what = what.slice(0, -", seamless loop".length).trim();
    const subject = `Cover art for a sound effect: ${what}`;
    return `${subject.slice(0, 578)}. No text, no letters.`;
  }
  const title = request.title?.trim();
  const description = request.description.trim();
  const lines = request.instrumental ? [] : (request.lyrics ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !/^\[.*\]$/.test(line)).slice(0, 2);
  const subject = `Album cover art for a song${title ? ` called ${title}` : ""}${description ? `: ${description}` : ""}.`;
  const content = `${subject}${lines.length ? ` Theme: ${lines.join(" ")}.` : ""}`;
  return `${content.slice(0, 578)} No text, no letters.`;
}

/** Uses the picture's stored result, including after Home resumes a picture job. */
export function finishSongCover(picture: PictureJob): void {
  if (picture.state !== "done" || !picture.files[0]) return;
  db.update(musicJobs).set({ coverFileId: picture.files[0].id, updatedAt: new Date().toISOString(), hlc: nextHlc() })
    .where(and(eq(musicJobs.coverJobId, picture.id), eq(musicJobs.personId, picture.personId))).run();
}

/** Covers are optional: every refusal and failure leaves the song alone. */
const starting = new Set<string>();
function songCoverBusy(actor: PersonRow, job: MusicJob): boolean {
  const previous = job.coverJobId ? getPictureJob(actor, job.coverJobId) : null;
  return starting.has(job.id) || previous?.state === "queued" || previous?.state === "running";
}
export async function startSongCover(actor: PersonRow, job: MusicJob, options: { seed?: number; prompt?: string; lowPriority?: boolean } = {}): Promise<"busy" | void> {
  if (songCoverBusy(actor, job)) return "busy";
  starting.add(job.id);
  try {
    const audience = routeAudience(actor);
    if (musicJobLockState(job, actor) !== "open") return;
    if (job.personId !== actor.id || !["queued", "running", "done"].includes(job.state) || job.temporary || !job.conversationId || !job.turnId || musicViewDenial(audience) || pictureDenial(audience)) return;
    const prompt = options.prompt?.trim() || coverPromptFor(job.request);
    const lane = laneOf(audience);
    if (refusePrompt(prompt, { lane }) || !(await pictureEngineReady())) return;
    const current = getMusicJobFor(actor, job.id);
    if (!current) return;
    const previous = current.coverJobId ? getPictureJob(actor, current.coverJobId) : null;
    if (previous && (previous.state === "queued" || previous.state === "running")) return "busy";
    const seed = options.seed ?? ((previous?.request.seed ?? Math.floor(Math.random() * 2147483647)) + 1) % 2147483647;
    const versions = current.coverFileId ? listVersions(actor, job.conversationId, current.coverFileId) : [];
    const source = versions.at(-1)?.id;
    // Covers stay conversation attachments so Files shows them like any made picture.
    const picture = await startPictureJob({ actor, conversationId: job.conversationId, turnId: job.turnId, temporary: false,
      purpose: "cover", kind: "generate", prompt, // MUSIC-GEN-22: a child's cover is the child lane's cartoon (the look forced, as pictures do) and a teen's is all-ages; the picture job's own finished check
      // holds the cover to the person's lane. A cover never takes from a child's daily allowance (the song itself took one).
      body: { prompt: lane === "child" ? forceCartoon(prompt) : prompt, size: "1024x1024", n: 1, seed, audience: lane === "adult" && adultStylesAllowed() ? "adult" : "all-ages", ...(lane === "child" ? { negative_prompt: CHILD_NEGATIVE_PROMPT } : {}) },
      ...(options.lowPriority ? { lowPriority: true } : {}),
      ...(source ? { edit: { sourceId: source, label: "New cover", method: "instruct" as const } } : {}),
    });
    const latest = getMusicJobFor(actor, job.id);
    if (!latest) return;
    latest.coverJobId = picture.id;
    saveMusicJob(latest);
    // An immediate picture result can settle before its id is linked to the song.
    finishSongCover(picture);
  } catch (error) {
    // A cover never fails the song; the job id and code are logged, never the prompt.
    try { console.warn(`[music] cover failed for job ${job.id}: ${error instanceof StackMusicError ? error.code : "failed"}`); } catch { /* logging never throws */ }
  }
  finally { starting.delete(job.id); }
}
