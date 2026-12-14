import { recordRunJob, recordShotFailure, recordShotJob, recordShotNote } from "./progressStore";
import { filmFallbackNote, makeFilmClipWithFallback } from "@/lib/films/clipTier";
import { featureLevel } from "@/lib/featureLevels";
import { holdsMax } from "@/lib/tiers";
import { measureClipDrift } from "@/lib/films/fidelity";
import { clipPrompt } from "@/lib/films/typeGuides";
import { whiteboxGuide } from "@/lib/films/whiteboxScene";
import sharp from "sharp";
import { createHash } from "node:crypto";
import type { PersonRow } from "@/types";
import { attachmentFilePath, getAttachment, readAttachment, storeFile } from "@/lib/attachments";
import { pinFilmSong } from "@/lib/films/pinSong";
import { checkImages } from "@/lib/pictures/ageCheck";
import { gateFinished } from "@/lib/pictures/laneGate";
import { submitGeneration, submitEdit, getGenerationJob, fetchPicture, cancelOrDelete } from "@/lib/pictures/stack";
import { fullViewForJob } from "@/lib/stack/fullView";
import { createMediaProduction, getMediaProduction } from "@/lib/mediaProductions";
import { createMediaSubject, listMediaSubjects, loadSubjectReferences, subjectsForNames, subjectViewById } from "@/lib/mediaSubjects";
import { pickStarter } from "./pictures";
import { filmCreditLines, storedFilmCredits } from "@/lib/creations/credits";
import { resolveOrCreateConversation, logTurn } from "@/lib/conversationHistory";
import { newConversationTurnId } from "@/lib/id";
import { runGenerateMusic } from "@/lib/music/tool";
import { shotLines, shotSpeaks } from "@/lib/films/lines";
import { runMakeSound } from "@/lib/music/soundMaker";
import { getMusicJobFor } from "@/lib/music/jobs";
import { musicJobLockState, LOCKED_MUSIC_START_LINE } from "@/lib/music/lock";
import { fileLockState } from "@/lib/adultLock";
import { runGenerateVideo } from "@/lib/videos/tool";
import { VIDEO_STACK_UNREACHABLE_LINE } from "@/lib/videos/tool";
import { videoStackReachable } from "@/lib/videos/ready";
import { makeAudienceOf } from "@/lib/videos/make";
import { getVideoJobByFileFor, getVideoJobFor, videoJobHasAnotherTake } from "@/lib/videos/jobs";
import { runEditVideo } from "@/lib/videos/editTool";
import { stageFilesForStack } from "@/lib/videos/stackEdit";
import { readFileSync } from "node:fs";
import { laneOfPerson } from "@/lib/pictures/laneGate";
import { voiceForSpeech } from "@/lib/voiceForSpeech";
import { speakToBytes } from "@/lib/voiceover";
import { refuseVideoPrompt } from "@/lib/videos/policy";
import { audioSeconds } from "@/lib/videos/audioLength";
import { extractKeyframes } from "@/lib/pictures/keyframes";
import { runStackEdit } from "@/lib/videos/stackEdit";
import { applyAssemblyPolicy, assemblyFor } from "@/lib/films/assemblyPolicy";
import { DEFAULT_CROSSFADE_S, filmOps, filmOverhead, titleCardText, MAX_EDIT_OPS, MAX_EDIT_SECONDS, overlayOp, seamJoinOps, type JoinTransition } from "@/lib/videos/editPlan";
import { captureLookCall } from "./captureLook";
import { planFilm, type FilmPlan, type PlanFilmInput } from "./plan";
import { getFilmTypeProfile } from "./reelFormats";
import { verifyFinishedFilmBytes, verifyShotClipBytes } from "./verifyFinished";
import { changeMusic, isTransientStackError, redoShot, runFilm, type FilmEngines, type FilmStage } from "./run";
import { tmpdir } from "node:os";
import { checkClipFile } from "@/lib/videos/stackClipCheck";
// FILM-MOUTH-FACE-01 (architect APPROVED, fix A): the mouth check reaches face code, so it is loaded only when a take is checked; the chat picture path must not reach face code statically (tests/turnMachine/pictureParts.test.ts).

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason ?? new Error("Aborted"));
  const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
  const abort = () => { clearTimeout(timer); reject(signal.reason ?? new Error("Aborted")); };
  signal.addEventListener("abort", abort, { once: true });
});

let filmPollTimingForTests: { intervalMs: number; unreachableIntervalMs: number } | null = null;
export function __setFilmPollTimingForTests(timing: { intervalMs: number; unreachableIntervalMs: number } | null): void { filmPollTimingForTests = timing; }
async function poll<T>(read: () => T | null, signal: AbortSignal, timeout: number, failed: (job: T) => string | null): Promise<T> {
  const deadline = Date.now() + timeout;
  let unreachablePolls = 0;
  while (Date.now() < deadline) {
    if (signal.aborted) throw signal.reason ?? new Error("Aborted");
    let reachable = false;
    try { reachable = await (filmStackReachableForTests ?? videoStackReachable)(); } catch { reachable = false; }
    if (!reachable) {
      unreachablePolls++;
      if (unreachablePolls >= 3) throw new Error(VIDEO_STACK_UNREACHABLE_LINE);
      await sleep(filmPollTimingForTests?.unreachableIntervalMs ?? 5_000, signal);
      continue;
    }
    unreachablePolls = 0;
    const job = read();
    if (job) { const issue = failed(job); if (issue) throw new Error(issue); if ((job as { state?: string }).state === "done") return job; }
    await sleep(filmPollTimingForTests?.intervalMs ?? 250, signal);
  }
  throw new Error("The job took too long. Try again.");
}
export async function __pollFilmJobForTests<T>(read: () => T | null, signal: AbortSignal, timeout: number, failed: (job: T) => string | null): Promise<T> { return poll(read, signal, timeout, failed); }
/** Test seam for the film video poll's reachability loop; production calls videoStackReachable. */
let filmStackReachableForTests: (() => Promise<boolean>) | null = null;
export function __setFilmStackReachableForTests(reader: (() => Promise<boolean>) | null): void { filmStackReachableForTests = reader; }

/** The picture seed for a shot: the same for the first draft (the shot id alone), a new one for each "make this shot again" so a redo is a different picture. */
export function stillSeed(shotId: string, redos: number): number {
  return createHash("sha256").update(redos > 0 ? `${shotId}#${redos}` : shotId).digest().readUInt32BE(0);
}

export function backgroundTurn(actor: PersonRow) {
  const conversation = resolveOrCreateConversation(actor, "chat");
  if (!conversation.ok) throw new Error(conversation.error);
  const turnId = newConversationTurnId();
  logTurn(actor, "chat", "Make a film", { reply: { text: "Making your film." }, source: "plugin", plugin_id: "film", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
  return { conversationId: conversation.value.id, turnId };
}

/** How far a still may move away from a supplied character picture (0 keeps it, 1 ignores it). */
const REFERENCE_STILL_STRENGTH = 0.6;
/** FILM-COMPOSE-01: the place (else the person, else the object) is the picture the image engine edits; the others are its references (at most two). */
export async function submitComposition(pictured: ReadonlyArray<{ subject: { name: string; kind: string }; picture: { bytes: Uint8Array; mediaType: string } }>, scene: string, styleSentence = ""): Promise<{ job: string; done: null }> {
  const order = ["place", "character", "prop"];
  const sorted = [...pictured].sort((a, b) => order.indexOf(a.subject.kind) - order.indexOf(b.subject.kind));
  const base = sorted[0]!, references = sorted.slice(1, 3);
  const instruction = `${styleSentence ? `${styleSentence.trim()} ` : ""}${scene} This picture is the setting${base.subject.kind === "place" ? "" : " and the first subject"}. ${references.map((ref, i) => `Reference picture ${i + 1} shows ${ref.subject.name}: keep it exactly as it looks there${ref.subject.kind === "character" ? ", keeping the same pose and holding the object if there is one" : ", its shape and color; any writing or printing on it is turned away from the camera and not visible"}.`).join(" ")}`.slice(0, 1500);
  const form = new FormData();
  form.append("image", new File([new Uint8Array(base.picture.bytes)], "picture", { type: base.picture.mediaType }));
  form.append("operation", "edit");
  form.append("instruction", instruction);
  form.append("image_source", "uploaded");
  const fields = ["reference", "reference2"] as const;
  references.forEach((ref, i) => { form.append(fields[i]!, new File([new Uint8Array(ref.picture.bytes)], "reference", { type: ref.picture.mediaType })); form.append(`${fields[i]}_source`, "uploaded"); });
  form.append("timeout_ms", "1");
  return { ...(await submitEdit(form)), done: null };
}

/** One plain line, once per film, when a Max shot was made below full HD. */
const FULL_HD_NOTE = "Not every shot is full HD.";
const fullHdLine = (route: string) => `${FULL_HD_NOTE} ${route.replace(/\s+/g, " ").trim()} A shot of 5 seconds or less is made in full HD when this computer can hold it.`;
export function realFilmEngines(input: { actor: PersonRow; signal: AbortSignal; productionId: string; faceless?: boolean }): FilmEngines {
  const { actor, signal, productionId, faceless = false } = input;
  let turn: ReturnType<typeof backgroundTurn> | null = null;
  // CREATOR-05: a plan name is turned into its subject through this film's own cast (role name to subject id, set when the run made or took each member), so a
  // member picked from the `@` list (a household member included) is loaded by its id with its own pictures; only a name the cast does not hold is looked up by name.
  const subjectOf = (name: string) => {
    const role = getMediaProduction(actor, productionId)?.cast.find((entry) => entry.role === name);
    const subject = role ? subjectViewById(role.subject_id) : null;
    return subject ? loadSubjectReferences(actor, [subject])?.[0] : subjectsForNames(actor, [name])?.[0];
  };
  const state = { actor, surface: "chat", planBasis: { surfaceClass: "written" }, conversationId: null, turnId: null, temporary: false, ephemeral: false } as never;
  const engines: FilmEngines = {
    async waitForIdle() {},
    async ensureSubject({ name, kind, locked, subjectId }) {
      // CREATOR-05: a member cast from the `@` list is its own subject (already checked when it was picked): never found by name, never made blank.
      if (subjectId) {
        if (!subjectViewById(subjectId)) throw new Error("A cast member for this film is no longer available.");
        return subjectId;
      }
      const found = listMediaSubjects(actor).find((subject) => subject.name === name) ?? listMediaSubjects(actor).find((subject) => subject.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());
      if (found) return found.id;
      const subject = createMediaSubject(actor, { name, kind, look: locked, referenceIds: [] }, "film");
      try { const { captureLook } = await import("@/lib/castLook"); await captureLook(actor, subject.id, { filmCast: true }); } catch { /* Model sheets are optional; the saved subject remains usable. */ }
      return subject.id;
    },
    async makeStill({ shot, castLocked, exactReference, styleSentence }) {
      if (!(await videoStackReachable())) throw new Error(VIDEO_STACK_UNREACHABLE_LINE);
      // A product that was held back and is shown now keeps its own picture: an image model redraws printed writing as nonsense (seen 2026-11-12:
      // "LITOKCUE RONHICSE"), and the writing is what the reveal is for. The picture is fitted to the film's frame on a soft copy of itself.
      const aloneNames = castLocked.map((line) => line.split(":")[0]!.trim()).filter((name) => subjectOf(name)?.references[0]);
      // Only when the product is the one supplied picture in the shot: with the actor and the place also there, the shot is composed from all three below.
      // FILM-REAL-04: a shot whose only supplied picture is a place or an object uses that photo itself as its first frame (no image model, so nothing
      // is redrawn): the film shows his factory floor, not a model's idea of one. A place fills the frame; an object keeps its shape on a soft copy of itself.
      const single = aloneNames.length === 1 ? subjectOf(aloneNames[0]!) : undefined;
      const exactSubject = exactReference && aloneNames.length < 2 ? subjectOf(exactReference) : single && single.subject.kind !== "character" ? single : undefined;
      if (exactSubject?.references[0]) {
        const picture = exactSubject.references[0];
        const base = sharp(Buffer.from(picture.bytes), { failOn: "error" }).rotate();
        const place = exactSubject.subject.kind === "place";
        let fitted: Buffer;
        if (place) fitted = await base.clone().resize(1024, 576, { fit: "cover" }).png().toBuffer();
        else {
          const backdrop = await base.clone().resize(1024, 576, { fit: "cover" }).blur(28).modulate({ brightness: 0.85 }).png().toBuffer();
          const front = await base.clone().resize(1024, 576, { fit: "inside" }).png().toBuffer();
          fitted = await sharp(backdrop).composite([{ input: front, gravity: "centre" }]).png().toBuffer();
        }
        const kept = storeFile(actor, { conversationId: null, turnId: null, mediaType: "image/png", bytes: fitted, provenance: `picture-gen:${JSON.stringify({ v: 1, audience: "all-ages", job: `reference-${shot.id}`, index: 0, seed: 0, width: 1024, height: 576 })}`, retention: "kept", name: `Film still ${shot.id}`, deduplicate: false });
        if (kept.ok) return kept.value.id;
      }
      const blocking = (shot as typeof shot & { blocking?: string }).blocking || whiteboxGuide(shot);
      const prompt = [styleSentence, shot.still, blocking, ...castLocked].filter(Boolean).join(" ");
      const seed = stillSeed(shot.id, (shot as { redos?: number }).redos ?? 0);
      const view = fullViewForJob("adult", actor);
      // A character the person supplied pictures for starts the still from that picture, so the face carries through (retry from words alone if the Stack declines it).
      const starter = pickStarter(shot.still, castLocked.map((line) => line.split(":")[0]!.trim()).flatMap((name) => { const picture = subjectOf(name)?.references[0]; return picture ? [{ name, picture }] : []; }))?.picture;
      const body = { prompt, size: "1024x576", n: 1, seed, audience: "adult" as const, timeout_ms: 1 };
      // A shot that shows several supplied pictures together (the actor holding the product outside the factory) is composed from them: the place is the
      // picture that is edited and the person and the object ride along as references (the image engine takes two), so each keeps its own look.
      const pictured = castLocked.map((line) => line.split(":")[0]!.trim()).flatMap((name) => { const found = subjectOf(name); return found?.references[0] ? [{ subject: found.subject, picture: found.references[0] }] : []; });
      const composed = pictured.length >= 2 ? await submitComposition(pictured, prompt, styleSentence).catch((error) => { if (isTransientStackError(error)) throw error; return null; }) : null;
      const submitted = composed ?? (starter
        ? await submitGeneration({ ...body, init_image: Buffer.from(starter.bytes).toString("base64"), image_source: "uploaded", strength: REFERENCE_STILL_STRENGTH }).catch(() => submitGeneration(body))
        : await submitGeneration(body));
      recordShotNote(productionId, shot.id, { still_job: submitted.job });
      try {
        let finished = !!submitted.done?.length;
        const deadline = Date.now() + 8 * 60_000;
        while (!finished && Date.now() < deadline) {
          if (signal.aborted) throw signal.reason ?? new Error("Aborted");
          const job = await getGenerationJob(submitted.job, view);
          if (job.state === "failed" || job.state === "cancelled") throw new Error("The picture could not be made.");
          if (job.state === "done") finished = true;
          else await sleep(250, signal);
        }
        if (!finished) throw new Error("The picture took too long. Try again.");
        const bytes = await fetchPicture(submitted.job, 0, view);
        const meta = await sharp(bytes, { failOn: "error" }).metadata();
        if (meta.format !== "png" || !meta.width || !meta.height) throw new Error("The picture could not be checked.");
        const checks = await checkImages([bytes], "picture");
        const decision = await gateFinished({ actor, kind: "picture", jobId: `film-still:${shot.id}`, adultOnly: true, checks, images: [bytes], prompt });
        if (decision.action === "withhold") throw new Error(decision.line);
        const saved = storeFile(actor, { conversationId: null, turnId: null, mediaType: "image/png", bytes, provenance: `picture-gen:${JSON.stringify({ v: 1, audience: "all-ages", job: submitted.job, index: 0, seed, width: meta.width, height: meta.height })}`, retention: "kept", name: `Film still ${shot.id}`, deduplicate: false });
        if (!saved.ok) throw new Error(saved.error);
        return saved.value.id;
      } catch (error) { void cancelOrDelete(submitted.job); throw error; }
    },
    async makeClip({ shot, endStillFileId, anchorStillFileId, lines = [], takeOf, styleSentence, typeGuide }) {
      if (!(await videoStackReachable())) throw new Error(VIDEO_STACK_UNREACHABLE_LINE);
      // The old door's sentence: today's generic Say for one line; an exchange names each speaker. No per-engine wording.
      const said = lines.length === 0 ? "" : lines.length === 1 ? ` Say "${lines[0]!.text}".` : lines.map((entry) => ` ${entry.speaker === "Narration" ? "A voice" : entry.speaker} says "${entry.text}".`).join("");
      const blocking = (shot as typeof shot & { blocking?: string }).blocking || whiteboxGuide(shot);
      const prompt = clipPrompt(`${styleSentence ? `${styleSentence.trim()} ` : ""}${shot.motion}${said}${blocking ? ` ${blocking}` : ""}`, typeGuide);
      // VF-ROUTE-01 follow-up: the shot goes to the generic door as a film shot (its look paragraph and its line as one dialogue entry; the Stack picks the recipe and the size). A Stack that does not list those keys, or refuses the shot, takes the old door with the prompt above, as before.
      const filmShot = { look: `${styleSentence ? `${styleSentence.trim()} ` : ""}${shot.still}${typeGuide ? ` ${typeGuide.look}` : ""}`.slice(0, 1200), ...(shot.keep_context === true ? { keep_context: true } : {}), ...(shot.sound?.trim() ? { sound: shot.sound.trim().slice(0, 240) } : {}), ...(lines.length ? { dialogue: lines.map((entry) => ({ speaker: entry.speaker, text: entry.text.slice(0, 160) })) } : {}) };
      // Another take of a shot (the repair): the first take's video job names it, so the Stack makes it with the same route and recipe and a new seed.
      const firstJob = takeOf ? getVideoJobByFileFor(actor, takeOf) : null;
      const anchor = anchorStillFileId ? getAttachment(actor, anchorStillFileId) : null;
      // The Stack reads a picture by path only inside the media folders Home declared (the attachments folder is not one), so the anchor still is copied into
      // the Stack-readable staging folder, and the copy is removed when this clip is over (it used to stay until the next restart's sweep, one picture
      // per shot). No copy (remote Stack, failed copy) means no anchor flag, never a path it refuses.
      let anchorStage: Awaited<ReturnType<typeof stageFilesForStack>> = null;
      if (anchor?.ok) {
        try { anchorStage = await stageFilesForStack([{ bytes: new Uint8Array(readFileSync(attachmentFilePath(anchor.value.storage_path))), ext: "png" }]); } catch { anchorStage = null; }
      }
      const anchorPath = anchorStage?.paths[0];
      try {
      const householdLevel = featureLevel("video");
      const clipAttempt = await makeFilmClipWithFallback({
        householdLevel,
        holdsMax: holdsMax(actor, "video"),
        refusalCode: (error) => error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null,
        make: async (tier) => {
          const attempt = await runGenerateVideo({ filmShot, ...(firstJob ? { takeOf: firstJob.id, retakeOf: firstJob.id } : {}), state, args: { prompt, production: productionId, shot: shot.id, seconds: shot.seconds, quality: tier === "standard" ? "quick" : "detailed", ...(tier !== "standard" ? { tier } : {}), ...(endStillFileId ? { end_frame: endStillFileId } : {}), ...(anchorPath ? { anchor_to_shot_1: true, anchor_image_path: anchorPath } : {}) }, callId: `film-${shot.id}`, spoken: false, audience: makeAudienceOf(actor) });
          if (attempt.status === "failed" && attempt.errorCode) throw Object.assign(new Error(attempt.errorCode), { code: attempt.errorCode });
          return attempt;
        },
      });
      const result = clipAttempt.value;
      const jobId = (result.result?.data as { videoJobId?: string } | undefined)?.videoJobId;
      if (!jobId) {
        const why = JSON.stringify(result.result?.reply ?? result).slice(0, 500);
        console.error(`[film] clip ${shot.id} refused: ${why}`);
        // The engine being unavailable (a restarting Stack answers "no video model is installed") is a wait, not an end: the step runner retries it.
        const unavailable = (result as { failureKind?: string; errorCode?: string }).failureKind === "unavailable" || (result as { errorCode?: string }).errorCode === "no_engine";
        // VF-FILMPROGRESS-01: plain words for the render page; the raw reason above stays in the log only.
        if (unavailable) recordShotNote(productionId, shot.id, { held_reason: "Waiting for the video maker" }); else recordShotFailure(productionId, shot.id, "The video could not be started.");
        throw Object.assign(new Error(`The video could not be started: ${why}`), unavailable ? { code: "unavailable" } : {});
      }
      recordShotJob(productionId, shot.id, jobId);
      const job = await poll(() => getVideoJobFor(actor, jobId), signal, 25 * 60_000, (value) => value.state === "failed" || value.state === "cancelled" ? "The video did not finish." : null).catch((error) => { recordShotFailure(productionId, shot.id, error instanceof Error && error.message ? error.message : "This shot did not finish."); throw error; });
      const id = job.files[0]?.id;
      if (!id) throw new Error("The finished video is unavailable.");
      const admittedSize = (job.request as { size?: string }).size;
      if (clipAttempt.fellBack && admittedSize) recordShotNote(productionId, shot.id, { note: filmFallbackNote(admittedSize) });
      // At Max the Stack makes a film shot in full HD only when it is at most 5 seconds and this computer can hold it; its route line says when it did not. The plan's shot lengths decide, so say so once (no shot is split).
      const route = (job.request as { routeReason?: string; tier?: string }).routeReason;
      if (job.request.tier === "max" && route && !/full HD/i.test(route) && !engines.note?.includes(FULL_HD_NOTE)) engines.note = [engines.note, fullHdLine(route)].filter(Boolean).join(" ");
      return id;
      } finally { anchorStage?.cleanup(); }
    },
    async measureClip({ stillFileId, clipFileId, seconds }) {
      const still = readAttachment(actor, stillFileId), clip = readAttachment(actor, clipFileId);
      return still.ok && clip.ok ? measureClipDrift(still.value.bytes, clip.value.bytes, seconds) : null;
    },
    async checkTake({ shot, clipFileId }) {
      // The Stack's whole-clip frame check (black, frozen, soft, jump, face drift): the same evidence the single-clip path uses. A failed check never blocks a film.
      const clip = readAttachment(actor, clipFileId);
      if (!clip.ok) return { checked: false, findings: [] };
      const file = `${tmpdir()}/take-${clipFileId}.mp4`;
      try {
        await Bun.write(file, clip.value.bytes);
        const check = await checkClipFile(file);
        const findings: Array<{ code: string; level: "serious" | "warning"; message: string }> = check.findings.map((f) => ({ code: f.code, level: f.level, message: f.message }));
        let checked = check.checked;
        if (shotSpeaks(shot)) {
          const frames = await extractKeyframes(clip.value.bytes, null, 4);
          if (frames?.length) {
            const cast = (getMediaProduction(actor, productionId)?.cast ?? []).flatMap((member) => {
              const subject = subjectViewById(member.subject_id);
              if (!subject) return [];
              const references = loadSubjectReferences(actor, [subject])?.[0]?.references;
              return references?.[0] ? [{ reference: references[0].bytes }] : [];
            });
            const { checkMouth } = await import("@/lib/films/mouthCheck");
            const mouth = await checkMouth(frames, cast);
            checked ||= mouth.checked;
            findings.push(...mouth.findings);
          }
        }
        // A shot that walks gets one question over four time-ordered frames: forward, and feet that step. A serious finding makes best-of-N take another take.
        const motionText = `${shot.still} ${shot.motion}`;
        const { WALKING_SHOT } = await import("@/lib/films/motionCheck");
        if (!shotSpeaks(shot) && WALKING_SHOT.test(motionText)) {
          const frames = await extractKeyframes(clip.value.bytes, null, 4);
          if (frames?.length) {
            const { checkMotion } = await import("@/lib/films/motionCheck");
            const motion = await checkMotion(frames, motionText);
            checked ||= motion.checked;
            findings.push(...motion.findings);
          }
        }
        return { checked, findings };
      } catch { return { checked: false, findings: [] }; }
      finally { await Bun.file(file).delete().catch(() => undefined); }
    },
    async makeNarration({ shot, text }) {
      if (!text || refuseVideoPrompt(text, { lane: "adult" })) throw new Error("The narration line could not be used.");
      const voice = voiceForSpeech({ actor });
      const spoken = await speakToBytes(text, voice);
      if (!spoken.ok || spoken.seconds === null) throw new Error("Home can't speak right now. Try again in a minute.");
      const saved = storeFile(actor, { conversationId: null, turnId: null, mediaType: "audio/wav", bytes: spoken.bytes, provenance: `voiceover:${JSON.stringify({ v: 1, source: "film-narration", shot: shot.id, engine: spoken.engine, ...(spoken.revision ? { revision: spoken.revision } : {}), voice, kind: "household" })}`, retention: "kept", name: `Film narration ${shot.id}`, deduplicate: false });
      if (!saved.ok) throw new Error("Home could not keep the narration file.");
      return { fileId: saved.value.id, seconds: spoken.seconds };
    },
    async readNarration({ fileId }) {
      const result = readAttachment(actor, fileId);
      if (!result.ok) throw new Error("The saved narration could not be read.");
      const seconds = audioSeconds(result.value.bytes);
      if (seconds === null) throw new Error("The saved narration length could not be measured.");
      return { fileId, seconds };
    },
    async makeMotionClip({ shot, stillFileId, narrationFileId, seconds }) {
      const still = readAttachment(actor, stillFileId), narration = readAttachment(actor, narrationFileId);
      if (!still.ok || !narration.ok) throw new Error("A film picture or narration file is missing.");
      const direction = shot.motion.toLowerCase();
      const pan = direction === "pan left" ? "left" : direction === "pan right" ? "right" : "none";
      const zoomFrom = direction === "zoom out" ? 1.2 : 1;
      const zoomTo = direction === "zoom out" ? 1 : direction === "zoom in" ? 1.2 : 1;
      const duration = Math.max(shot.seconds, seconds + 0.6);
      const edited = await runStackEdit({ inputs: [{ bytes: still.value.bytes, ext: "png" }, { bytes: narration.value.bytes, ext: "wav" }], ops: [{ op: "kenburns", zoom_from: zoomFrom, zoom_to: zoomTo, pan, duration_s: duration }, { op: "audio_overlay", input: 1, gain_db: 0, clip_gain_db: -60, start_s: 0, duck: false }], name: `film-${shot.id}.mp4`, signal });
      if (!edited.ok) throw new Error(edited.line);
      const frames = await extractKeyframes(edited.bytes, edited.seconds);
      if (!frames?.length) throw new Error("The finished clip could not be checked.");
      const checks = await checkImages(frames, "video");
      const decision = await gateFinished({ actor, kind: "video", jobId: `film-motion:${shot.id}`, adultOnly: true, checks, images: frames, prompt: shot.still });
      if (decision.action === "withhold") throw new Error(decision.line);
      const saved = storeFile(actor, { conversationId: null, turnId: null, mediaType: "video/mp4", bytes: edited.bytes, provenance: `video-edit:${JSON.stringify({ v: 1, kind: "film-motion", shot: shot.id, still: stillFileId, narration: narrationFileId, seconds: edited.seconds })}`, retention: "kept", name: `Film clip ${shot.id}`, deduplicate: false });
      if (!saved.ok) throw new Error(saved.error);
      return saved.value.id;
    },
    async makeMusic({ brief, seconds }) {
      turn ??= backgroundTurn(actor);
      const result = await runGenerateMusic({ state: { actor, surface: "chat", conversationId: turn.conversationId, turnId: turn.turnId, temporary: false, planBasis: { surfaceClass: "written" }, context: [], utterance: brief, musicAllowed: true, musicEditAllowed: true, crisis: false } as never, args: { description: brief, instrumental: true, seconds, tier: "standard" }, callId: "film-music", spoken: false });
      const jobId = (result.result?.data as { musicJobId?: string } | undefined)?.musicJobId;
      if (!jobId) throw new Error("The song could not be started.");
      recordRunJob(productionId, "music", jobId);
      const job = await poll(() => getMusicJobFor(actor, jobId), signal, 15 * 60_000, (value) => value.state === "failed" || value.state === "cancelled" ? value.errorLine ?? "The song did not finish." : null);
      if (musicJobLockState(job, actor) !== "open") throw new Error(LOCKED_MUSIC_START_LINE);
      if (!job.fileId) throw new Error("The finished song is unavailable.");
      pinFilmSong(actor.id, job.fileId, "Film song");
      return job.fileId;
    },
    async makeBed({ description, seconds }) {
      turn ??= backgroundTurn(actor);
      const result = await runMakeSound({ state: { actor, surface: "chat", conversationId: turn.conversationId, turnId: turn.turnId, temporary: false, planBasis: { surfaceClass: "written" }, context: [], utterance: description, musicAllowed: true, musicEditAllowed: true, crisis: false } as never, args: { description, seconds, loop: true }, callId: "film-bed", spoken: false });
      const jobId = (result.result?.data as { musicJobId?: string } | undefined)?.musicJobId;
      if (!jobId) throw new Error("The sound could not be started.");
      const job = await poll(() => getMusicJobFor(actor, jobId), signal, 10 * 60_000, (value) => value.state === "failed" || value.state === "cancelled" ? value.errorLine ?? "The sound did not finish." : null);
      if (!job.fileId) throw new Error("The finished sound is unavailable.");
      pinFilmSong(actor.id, job.fileId, "Film sound bed");
      return job.fileId;
    },
    async assemble({ plan: planned, clipFileIds, musicFileId, beds }) {
      // FILM-CRAFT item 2: the type decides the cards, the bars, the look and the seams (idempotent; a faceless film keeps its own rules).
      const plan = faceless ? planned : applyAssemblyPolicy(planned);
      if (musicFileId && fileLockState(actor, musicFileId) !== "open") throw new Error(LOCKED_MUSIC_START_LINE);
      if (faceless) {
        if (!musicFileId) throw new Error("The film needs its music.");
        const production = await import("@/lib/mediaProductions").then(({ getMediaProduction }) => getMediaProduction(actor, productionId));
        if (!production) throw new Error("The film production is unavailable.");
        const shots = production.episodes.flatMap((episode) => episode.scenes.flatMap((scene) => scene.shots));
        const clipIds = clipFileIds;
        if (clipIds.length < 2) throw new Error("Make at least two shots first.");
        const transitions = plan.shots.slice(1, clipIds.length).map((shot) => (shot.transition ?? "fade") as JoinTransition);
        const castCredits = plan.credits_card === false ? [] : storedFilmCredits(productionId, production.cast, (id) => subjectViewById(id)?.name);
        // CREATOR-03: the stored cast link first; the plan's names only for a film with nothing stored (made before the store).
        const creditLines = plan.credits_card === false ? [] : [...filmCreditLines(castCredits, plan.credits, plan.cast.map((member) => member.name)).filter((entry) => !/^(unnamed|unknown|n\/a|none|tbd|(?:a )?real person'?s name)$/i.test(entry.name.trim()) && entry.name.trim().length > 0), { role: "Made with", name: "MaiPai" }];
        const showTitle = plan.title_card !== false, showCredits = plan.credits_card !== false;
        const rest = filmOps({ includeJoin: false, title: showTitle ? plan.title : undefined, summary: plan.summary, credits: showCredits ? creditLines : undefined, look: plan.look, letterbox: plan.letterbox });
        // The join may spend what the Stack's 12 steps leave after the look, letterbox, title, credits and the music step.
        const join = seamJoinOps(transitions, DEFAULT_CROSSFADE_S, MAX_EDIT_OPS - rest.length - 1);
        // Every seam but a straight cut overlaps by the blend length, the same sum the Stack makes (a collapsed join uses one kind for all seams).
        const blended = join.reduce((sum, op) => op.op === "concat" ? sum : sum + ((op as { with?: number[] }).with?.length ?? transitions.length), 0);
        const videoSeconds = shots.map((shot) => plan.shots.find((item) => item.id === shot.id)?.seconds ?? null);
        const lengthsKnown = videoSeconds.every((seconds): seconds is number => seconds !== null);
        const baseLength = lengthsKnown
          ? videoSeconds.reduce<number>((sum, seconds) => sum + seconds, 0) - blended * DEFAULT_CROSSFADE_S
          : videoSeconds.reduce<number>((sum, seconds) => sum + (seconds ?? 0), 0);
        const added = filmOverhead(showTitle ? titleCardText(plan.title, plan.summary) : false, showCredits, creditLines.length);
        const totalSeconds = baseLength + added;
        if (totalSeconds > MAX_EDIT_SECONDS) throw new Error("That film would be longer than 10 minutes. Use shorter videos or fewer title and credit lines.");
        const clips = clipIds.map((id) => readAttachment(actor, id));
        const music = readAttachment(actor, musicFileId);
        if (clips.some((item) => !item.ok) || !music.ok) throw new Error("A film clip or music file is missing.");
        const credits = creditLines;
        const ops: import("@/lib/videos/stackEdit").EditOp[] = [];
        // The music bed ends with the picture: end_s is the film's length (known only when every shot has its length), and it fades out over its last 1.5 s.
        const overlay = overlayOp(clipIds.length, { gain_db: -12, clip_gain_db: 0, fade_out_s: 1.5, ...(lengthsKnown ? { end_s: Math.round(totalSeconds * 100) / 100 } : {}) }, 0, false);
        ops.push(...join, ...rest, overlay);
        if (ops.length > MAX_EDIT_OPS) throw new Error("That film needs too many editing steps.");
        const editInputs = clips.map((item) => {
          if (!item.ok) throw new Error("A film clip is missing.");
          return { bytes: item.value.bytes, ext: "mp4" };
        });
        const edited = await runStackEdit({ inputs: [...editInputs, { bytes: music.value.bytes, ext: "mp3" }], ops, name: "film-faceless.mp4", signal });
        if (!edited.ok) throw new Error(edited.line);
        const frames = await extractKeyframes(edited.bytes, edited.seconds);
        if (!frames?.length) throw new Error("The finished film could not be checked.");
        const checks = await checkImages(frames, "video");
        const decision = await gateFinished({ actor, kind: "video", jobId: `film-faceless:${productionId}`, adultOnly: true, checks, images: frames, prompt: plan.shots.map((shot) => shot.still).join(" ") });
        if (decision.action === "withhold") throw new Error(decision.line);
        const saved = storeFile(actor, { conversationId: null, turnId: null, mediaType: "video/mp4", bytes: edited.bytes, provenance: `video-edit:${JSON.stringify({ v: 1, kind: "film-faceless", clips: clipIds, music: musicFileId })}`, retention: "kept", name: `${plan.title}.mp4`, deduplicate: false });
        if (!saved.ok) throw new Error(saved.error);
        return saved.value.id;
      }
      const film = await runEditVideo({ state, args: { change: "film", production: productionId, seam_transitions: plan.shots.slice(1).map((shot) => shot.transition ?? "cut"), ...(assemblyFor(plan).fades ? {} : { title_fades: false }), ...(plan.title_card === false ? { no_title: true } : {}), ...(plan.credits_card === false ? { no_credits: true } : {}), ...(plan.look ? { look: plan.look } : {}), ...(plan.letterbox ? { letterbox: plan.letterbox } : {}) }, callId: "film-assemble", spoken: false });
      let id = (film.result?.data as { videoJobId?: string } | undefined)?.videoJobId;
      if (!id) { console.error("[film] assemble refused", JSON.stringify(film.result?.reply ?? film).slice(0, 600)); throw new Error("The film could not be assembled."); }
      recordRunJob(productionId, "edit", id);
      let job = await poll(() => getVideoJobFor(actor, id!), signal, 25 * 60_000, (value) => value.state === "failed" || value.state === "cancelled" ? (/isn.t ready/i.test(value.error ?? "") ? "The video editor is restarting." : "The film could not be assembled.") : null);
      let cut = job.files[0]?.id;
      if (!cut) throw new Error("The assembled film is unavailable.");
      const made = job.files[0]?.seconds;
      if (plan.target_seconds && typeof made === "number" && Math.abs(made - plan.target_seconds) > 1.5) engines.note = `It came out about ${Math.round(made)} seconds; you asked for ${plan.target_seconds}.`;
      // FILM-CRAFT item 7 (capture look): a separate edit of the CLEAN join. The join's own job was already checked clean; the look's job is checked again as the final file. A failure keeps the clean film.
      const lookCall = captureLookCall(plan, job.id, Date.now() / 1000);
      if (lookCall) {
        try {
          const look = await runEditVideo({ state, args: lookCall, callId: "film-capture-look", spoken: false });
          const lookId = (look.result?.data as { videoJobId?: string } | undefined)?.videoJobId;
          if (!lookId) throw new Error("capture look refused");
          recordRunJob(productionId, "edit", lookId);
          const looked = await poll(() => getVideoJobFor(actor, lookId), signal, 25 * 60_000, (value) => value.state === "failed" || value.state === "cancelled" ? "The camera look failed." : null);
          if (looked.files[0]?.id) { job = looked; cut = looked.files[0].id; }
        } catch (error) {
          if (signal.aborted) throw error;
          engines.note = "The film is ready, but I couldn't give it its camera look.";
        }
      }
      if (!musicFileId && !beds?.length) return cut;
      // FILM-CRAFT item 5 / B2.4: the score ducks under speech (only a film with spoken lines has anything to duck for); each location's bed goes under its run at a fixed quiet level.
      const speech = plan.shots.some((shot) => shotLines(plan, shot).length > 0);
      const mixed = await runEditVideo({ state, args: { change: "mix", clip: job.id, sound: "music", ...(musicFileId ? { track: musicFileId, ...(speech ? { duck: true } : {}) } : {}), ...(beds?.length ? { beds: beds.map((bed) => ({ track: bed.fileId, start_s: bed.start_s, seconds: bed.seconds })) } : {}) }, callId: "film-mix", spoken: false });
      id = (mixed.result?.data as { videoJobId?: string } | undefined)?.videoJobId;
      if (!id) { engines.note = "The film is ready, but I couldn't add its music."; return cut; }
      recordRunJob(productionId, "edit", id);
      try {
        job = await poll(() => getVideoJobFor(actor, id!), signal, 25 * 60_000, (value) => value.state === "failed" || value.state === "cancelled" ? "The music mix failed." : null);
        if (job.files[0]?.id) return job.files[0].id;
        engines.note = "The film is ready, but I couldn't add its music.";
        return cut;
      } catch (error) {
        if (signal.aborted) throw error;
        engines.note = "The film is ready, but I couldn't add its music.";
        return cut;
      }
    },
    /** Whether another take of this clip already exists (the clip check's own retake or a repair's): the shot's one retry is spent. */
    retakeSpent(clipFileId) { const job = getVideoJobByFileFor(actor, clipFileId); return !!job && videoJobHasAnotherTake(actor, job.id); },
    /** VF-REPAIR-01 slice 1: one shot's stored clip, checked alone by the same Stack check (never throws). */
    async verifyClip({ shot, clipFileId, text }, options) {
      const clip = readAttachment(actor, clipFileId);
      if (!clip.ok) return { checked: false };
      return verifyShotClipBytes(clip.value.bytes, { id: shot.id, seconds: shot.seconds, ...(text ? { text } : {}) }, options.signal);
    },
    /** VF-CHECK-01: the Stack checks the finished file against the plan's shot list and lines. Advisory; never throws. */
    songExists: (fileId) => getAttachment(actor, fileId).ok,
    async verifyCut({ plan, cutFileId, musicMixed }, options) {
      const cut = readAttachment(actor, cutFileId);
      if (!cut.ok) return { checked: false, lines: [] };
      return verifyFinishedFilmBytes(cut.value.bytes, plan, options.signal, undefined, musicMixed);
    },
  };
  return engines;
}

export async function makeFilm(input: { actor: PersonRow; idea: string; shots?: number; look?: string; castHints?: string[]; faceless?: boolean; signal: AbortSignal; onProgress?: FilmEngines["onProgress"] }): Promise<{ productionId: string; plan: FilmPlan; filmFileId: string; note?: string } | { line: string }> {
  if (input.actor.role === "guest" || laneOfPerson(input.actor) !== "adult") return { line: "Making a film is for adults on their own written screen." };
  const made = await planFilm({ idea: input.idea, shots: input.shots, look: input.look, castHints: input.castHints, faceless: input.faceless });
  if (!made.ok) return { line: made.line };
  const profileStyle = made.plan.preset === "tv-cartoon" ? getFilmTypeProfile(made.plan.preset)?.planner_text.split(/(?<=[.!?])\s/)[0] : undefined;
  const plan = { ...made.plan, style_sentence: (made.plan as FilmPlan & { style_sentence?: string }).style_sentence?.trim() || profileStyle || "" } as FilmPlan;
  const production = createMediaProduction(input.actor, { title: made.plan.title, summary: made.plan.summary });
  const engines = realFilmEngines({ actor: input.actor, signal: input.signal, productionId: production.id, faceless: input.faceless });
  engines.onProgress = input.onProgress;
  const completed = await runFilm({ actor: input.actor, productionId: production.id, plan, faceless: input.faceless, engines, signal: input.signal });
  const filmFileId = completed.finished_cut_file_ids.at(-1);
  if (!filmFileId) throw new Error("The film did not finish.");
  return { productionId: production.id, plan, filmFileId, ...(engines.note ? { note: engines.note } : {}) };
}

export async function resumeFilm(input: { actor: PersonRow; productionId: string; plan: FilmPlan; faceless?: boolean; signal: AbortSignal; onProgress?: FilmEngines["onProgress"]; /** The engines whose `note` the caller will read afterwards (the film's card note); made here when absent. */ engines?: FilmEngines }) {
  const engines = input.engines ?? realFilmEngines({ actor: input.actor, signal: input.signal, productionId: input.productionId, faceless: input.faceless }); engines.onProgress = input.onProgress;
  return runFilm({ ...input, engines });
}
export async function redoFilmShot(input: { actor: PersonRow; productionId: string; plan: FilmPlan; faceless?: boolean; shotId: string; signal: AbortSignal; onProgress?: FilmEngines["onProgress"] }) {
  const engines = realFilmEngines({ actor: input.actor, signal: input.signal, productionId: input.productionId, faceless: input.faceless }); engines.onProgress = input.onProgress;
  return redoShot({ ...input, engines });
}
export async function changeFilmMusic(input: { actor: PersonRow; productionId: string; plan: FilmPlan; faceless?: boolean; signal: AbortSignal; onProgress?: FilmEngines["onProgress"] }) {
  const engines = realFilmEngines({ actor: input.actor, signal: input.signal, productionId: input.productionId, faceless: input.faceless }); engines.onProgress = input.onProgress;
  return changeMusic({ ...input, engines });
}
