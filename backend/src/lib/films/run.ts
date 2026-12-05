import { getMediaProduction, setShotClip, setShotPicture, setShotVoiceLine, updateMediaProduction, clearShotArtifacts, type Production, type Shot } from "@/lib/mediaProductions";
import { filmTypeGuide } from "@/lib/films/typeGuides";
import { synthIdOfSubject } from "@/lib/mediaSubjects";
import type { PersonRow } from "@/types";
import { shotLines, shotText } from "./lines";
import type { FilmPlan } from "@/lib/films/plan";
import { assemblyFor } from "@/lib/films/assemblyPolicy";
import { bedPlan } from "@/lib/films/soundBeds";
import { getTakeQaReceipt, recordTakeQaReceipt, type TakeQaReceipt } from "./progressStore";

export type FilmStage = "cast" | "stills" | "clips" | "music" | "assemble" | "keep";
export class FilmStepError extends Error {
  constructor(readonly stage: FilmStage, message: string, readonly shotId?: string, cause?: unknown) { super(message, cause === undefined ? undefined : { cause }); this.name = "FilmStepError"; }
  get line(): string { return this.message; }
}
export interface FilmEngines {
  ensureSubject(input: { name: string; kind: "character" | "place" | "prop"; locked: string; /** A cast member the person picked: its subject, used as it is. */ subjectId?: string }, options: { signal: AbortSignal }): Promise<string>;
  makeStill(input: { shot: FilmPlan["shots"][number]; castLocked: string[]; styleSentence?: string; /** The name of a supplied product kept hidden until this shot: its own picture is the still (a model redraws writing as nonsense). */ exactReference?: string }, options: { signal: AbortSignal }): Promise<string>;
  makeClip(input: { shot: FilmPlan["shots"][number]; stillFileId: string; anchorStillFileId?: string; /** What this film type must look like and avoid (talking head, doorbell camera). */ typeGuide?: import("./typeGuides").FilmTypeGuide; styleSentence?: string; /** What the shot says, line by line with its speaker (FILM-LINES-01; read through `shotLines`). */ lines?: import("./plan").FilmShotLine[]; /** Another take of this shot: the file id of the first take (VF-REPAIR-01 slice 1; the engine sends `take_of`). */ takeOf?: string; /** The exact picture this clip must end on (the closing product shot follows it). */ endStillFileId?: string }, options: { signal: AbortSignal }): Promise<string>;
  /** FILM-REAL-05: how far a finished clip drifted from its starting picture (measure only; null when it cannot be measured). */
  measureClip?(input: { stillFileId: string; clipFileId: string; seconds: number }): Promise<{ first: number; middle: number; last: number } | null>;
  makeNarration?(input: { shot: FilmPlan["shots"][number]; /** What the shot says (the faceless narration). */ text: string }, options: { signal: AbortSignal }): Promise<{ fileId: string; seconds: number }>;
  readNarration?(input: { fileId: string }, options: { signal: AbortSignal }): Promise<{ fileId: string; seconds: number }>;
  makeMotionClip?(input: { shot: FilmPlan["shots"][number]; stillFileId: string; narrationFileId: string; seconds: number }, options: { signal: AbortSignal }): Promise<string>;
  makeMusic(input: { brief: string; seconds: number; faceless?: boolean }, options: { signal: AbortSignal }): Promise<string>;
  /** FILM-CRAFT item 5: one ambient bed (a sound file) for a place; absent on an engine set that has no sound engine. */
  makeBed?(input: { description: string; seconds: number }, options: { signal: AbortSignal }): Promise<string>;
  assemble(input: { plan: FilmPlan; clipFileIds: string[]; /** Null when the song could not be made: a film still ends with its picture and sound. */ musicFileId: string | null; /** FILM-CRAFT item 5: ambient beds made per location run, with where each starts in the finished film. */ beds?: Array<{ fileId: string; start_s: number; seconds: number }> }, options: { signal: AbortSignal }): Promise<string>;
  /** VF-CHECK-01: check the finished file against the plan (shots, lines, sound, picture). Lines are plain sentences for the film's card; `checked: false` means it could not be checked. */
  /** FILM-KEEP-01: false when the film's saved song is gone (so Resume makes it again instead of failing at the join). Absent means present. */
  songExists?(fileId: string): boolean;
  verifyCut?(input: { plan: FilmPlan; cutFileId: string; /** Whether music was mixed into the cut (checked against the type's music policy). */ musicMixed?: boolean }, options: { signal: AbortSignal }): Promise<{ checked: boolean; lines: string[]; entries?: import("./verifyFinished").VerdictEntry[]; faults?: import("./verifyFinished").FilmFault[] }>;
  /** VF-REPAIR-01 slice 1: one shot's stored clip checked alone (told apart from a fault in the cut). */
  verifyClip?(input: { shot: FilmPlan["shots"][number]; clipFileId: string; /** What the shot says, as one passage. */ text: string }, options: { signal: AbortSignal }): Promise<{ checked: boolean; faults?: import("./verifyFinished").FilmFault[] }>;
  /** Deterministic Stack take findings. Home classifies serious findings as problems and warnings as notes. */
  checkTake?(input: { shot: FilmPlan["shots"][number]; clipFileId: string }, options: { signal: AbortSignal }): Promise<{ checked: boolean; findings: Array<{ code: string; level: "serious" | "warning"; message: string; at_s?: number }> }>;
  /** Whether another take of this clip already exists, so the shot's one retry is spent (VF-REPAIR-01 slice 1; shared with the clip check's own retake). */
  retakeSpent?(clipFileId: string): boolean;
  /** A plain progress line for the film's own card while the run works (S6: the run's note). */
  say?: (line: string) => void;
  /** What the finished-film check found on the cut just made, for the repair step after the run. */
  lastCheck?: { cutId: string; musicFileId: string | null; beds?: Array<{ fileId: string; start_s: number; seconds: number }>; faults: import("./verifyFinished").FilmFault[]; lines: string[]; entries: import("./verifyFinished").VerdictEntry[] };
  waitForIdle(): Promise<void>;
  note?: string;
  onProgress?: (progress: { stage: FilmStage; done: number; total: number; shotId?: string }) => void;
}

function productionShots(production: Production): Shot[] { return production.episodes.flatMap((episode) => episode.scenes.flatMap((scene) => scene.shots)); }
function failIfAborted(signal: AbortSignal) { if (signal.aborted) throw signal.reason ?? new DOMException("The operation was aborted", "AbortError"); }
function lockedForShot(plan: FilmPlan, shot: FilmPlan["shots"][number]): string[] {
  return plan.cast.filter((member) => shot.still.toLocaleLowerCase().includes(member.name.toLocaleLowerCase())).map((member) => `${member.name}: ${member.locked}`);
}
function storeCast(actor: PersonRow, productionId: string, plan: FilmPlan, ids: string[]): Production {
  const current = getMediaProduction(actor, productionId)!;
  const cast = plan.cast.slice(0, ids.length).map((member, i) => ({ subject_id: ids[i]!, role: member.name, wardrobe_variant_ids: [], voice_choice: null, notes: member.locked, synth_id: synthIdOfSubject(ids[i]!) }));
  return updateMediaProduction(actor, productionId, { cast }) ?? current;
}

/** A Stack that is restarting (a deploy on this machine) answers 503 "back in about a minute". A film of many steps outlives such a restart, so a step
 *  waits and tries again instead of ending the film (found 2026-11-12: a film failed at its first still because a release restarted the Stack). */
export function isTransientStackError(error: unknown): boolean {
  const e = error as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (!e || typeof e !== "object") return false;
  if (e.code === "stack_restarting" || e.code === "unavailable" || e.code === "stack_unavailable") return true;
  if (e.status === 502 || e.status === 503 || e.status === 504) return true;
  return /ECONNREFUSED|socket refused|fetch failed|stack is not running|is restarting|editor is restarting|back by themselves/i.test(String(e.message ?? ""));
}
let retryDelays = [10_000, 20_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000];
export function __setFilmRetryDelaysForTests(delays: number[] | null): void { retryDelays = delays ?? [10_000, 20_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000]; }
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError")); }, { once: true });
  });
}

async function callEngine<T>(stage: FilmStage, shotId: string | undefined, engines: FilmEngines, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  failIfAborted(signal);
  await engines.waitForIdle();
  failIfAborted(signal);
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); }
    catch (error) {
      if (signal.aborted) failIfAborted(signal);
      if (isTransientStackError(error) && attempt < retryDelays.length) {
        engines.note = "The picture engine was restarting, so I waited and tried again.";
        await pause(retryDelays[attempt]!, signal);
        await engines.waitForIdle();
        failIfAborted(signal);
        continue;
      }
      throw new FilmStepError(stage, "I couldn't finish that part of the film. You can try again.", shotId, error);
    }
  }
}

export const TAKE_RETRIES = 2;
type TakeFinding = { code: string; message: string; disposition: "problem" | "note" };
/** BEST-OF-N: remakes a rejected take up to TAKE_RETRIES times and keeps the take with the fewest serious findings. A failed check or remake never loses the film: the best take so far stands. */
export async function bestOfN(input: { actor: PersonRow; productionId: string; plan: FilmPlan; planned: FilmPlan["shots"][number]; stillFileId: string; firstClipFileId: string; firstProblems: number; engines: FilmEngines; signal: AbortSignal }): Promise<{ clipFileId: string; problems: number; findings: TakeFinding[]; attempts: Array<{ clip_file_id: string; problems: number }> }> {
  const { planned, engines, signal } = input;
  const attempts = [{ clip_file_id: input.firstClipFileId, problems: input.firstProblems }];
  let best = { clipFileId: input.firstClipFileId, problems: input.firstProblems, findings: [] as TakeFinding[] };
  for (let n = 0; n < TAKE_RETRIES && best.problems > 0 && engines.checkTake; n++) {
    try {
      const clipFileId = await callEngine("clips", planned.id, engines, signal, () => engines.makeClip({ shot: planned, stillFileId: input.stillFileId, lines: shotLines(input.plan, planned), takeOf: input.firstClipFileId, ...(filmTypeGuide(input.plan.preset) ? { typeGuide: filmTypeGuide(input.plan.preset)! } : {}) }, { signal }));
      const checked = await callEngine("clips", planned.id, engines, signal, () => engines.checkTake!({ shot: planned, clipFileId }, { signal }));
      const findings = checked.checked ? checked.findings.map((f) => ({ code: f.code, message: f.message, disposition: f.level === "serious" ? "problem" as const : "note" as const })) : [];
      const problems = findings.filter((f) => f.disposition === "problem").length;
      attempts.push({ clip_file_id: clipFileId, problems });
      if (problems < best.problems) best = { clipFileId, problems, findings };
    } catch (error) { if (signal.aborted) throw error; break; }
  }
  return { ...best, attempts };
}

export async function runFilm(input: { actor: PersonRow; productionId: string; plan: FilmPlan; engines: FilmEngines; signal: AbortSignal; faceless?: boolean; /** FILM-ANIMATIC-01: make the cast and the stills, then stop so the person can play the animatic before any clip is rendered. */ stopAfterStills?: boolean }): Promise<Production> {
  const { actor, productionId, plan, engines, signal } = input;
  const faceless = input.faceless === true;
  let production = getMediaProduction(actor, productionId);
  if (!production || production.owner_person_id !== actor.id) throw new Error("That production is not available to you.");
  if (production.episodes.length === 0) {
    const episodes = [{ id: "film-episode", title: plan.title, scenes: [{ id: "film-scene", title: plan.title, shots: plan.shots.map(({ id }) => ({ id, subject_ids: [] })) }] }];
    production = updateMediaProduction(actor, productionId, { title: plan.title, summary: plan.summary, episodes, cast: [] }) ?? production;
  }

  let current = getMediaProduction(actor, productionId)!;
  const subjectIds: string[] = [];
  for (let i = 0; i < plan.cast.length; i++) {
    const role = current.cast.find((entry) => entry.role === plan.cast[i]?.name);
    if (role?.subject_id) subjectIds.push(role.subject_id);
    else {
      const member = plan.cast[i]!;
      const id = await callEngine("cast", undefined, engines, signal, () => engines.ensureSubject({ name: member.name, kind: member.kind, locked: member.locked, ...(member.subject_id ? { subjectId: member.subject_id } : {}) }, { signal }));
      subjectIds.push(id);
      current = storeCast(actor, productionId, plan, [...current.cast.map((entry) => entry.subject_id), id]);
      subjectIds.splice(0, subjectIds.length, ...current.cast.map((entry) => entry.subject_id));
      engines.onProgress?.({ stage: "cast", done: subjectIds.length, total: plan.cast.length });
    }
  }
  if (subjectIds.length && current.cast.length !== subjectIds.length) current = storeCast(actor, productionId, plan, subjectIds);

  let previousStill: { text: string; fileId: string } | null = null;
  for (let i = 0; i < plan.shots.length; i++) {
    const planned = plan.shots[i]!;
    const stored = productionShots(getMediaProduction(actor, productionId)!).find((shot) => shot.id === planned.id);
    if (!stored?.picture_file_id) {
      const reused: string | undefined = planned.keep_context === true && previousStill?.text === planned.still ? previousStill.fileId : undefined;
      const fileId: string = reused ?? await (async (): Promise<string> => {
        const styleSentence = (plan as FilmPlan & { style_sentence?: string }).style_sentence?.trim() || undefined;
        return callEngine("stills", planned.id, engines, signal, () => engines.makeStill({ shot: planned, castLocked: lockedForShot(plan, planned), styleSentence, exactReference: plan.cast.find((member) => member.reveal_last === true && planned.still.toLocaleLowerCase().includes(member.name.toLocaleLowerCase()))?.name }, { signal }));
      })();
      setShotPicture(actor.id, productionId, planned.id, fileId);
      previousStill = { text: planned.still, fileId };
    } else {
      previousStill = { text: planned.still, fileId: stored.picture_file_id };
    }
    engines.onProgress?.({ stage: "stills", done: i + 1, total: plan.shots.length, shotId: planned.id });
  }
  current = getMediaProduction(actor, productionId)!;
  if (input.stopAfterStills) return current;
  let continuityAnchor: string | null = null;
  for (let i = 0; i < plan.shots.length; i++) {
    const planned = plan.shots[i]!;
    const priorQa = getTakeQaReceipt(productionId, planned.id);
    if (priorQa?.decision === "rejected") throw new FilmStepError("clips", "A shot failed its picture check. Choose another take before finishing the film.", planned.id);
    const stored = productionShots(current).find((shot) => shot.id === planned.id);
    if (planned.keep_context !== true) continuityAnchor = null;
    if (planned.keep_context === true && !continuityAnchor && stored?.picture_file_id) continuityAnchor = stored.picture_file_id;
    if (!stored?.clip_file_id) {
      if (!stored?.picture_file_id) throw new FilmStepError("clips", "The shot's picture is missing.", planned.id);
      let fileId: string;
      if (faceless) {
        if (!engines.makeNarration || !engines.makeMotionClip || (stored.voice_line_id && !engines.readNarration)) throw new FilmStepError("clips", "The narration step is unavailable.", planned.id);
        const narration = stored.voice_line_id
          ? await callEngine("clips", planned.id, engines, signal, () => engines.readNarration!({ fileId: stored.voice_line_id! }, { signal }))
          : await callEngine("clips", planned.id, engines, signal, () => engines.makeNarration!({ shot: planned, text: shotText(plan, planned) }, { signal }));
        if (!stored.voice_line_id) setShotVoiceLine(actor.id, productionId, planned.id, narration.fileId);
        engines.onProgress?.({ stage: "clips", done: i * 2 + 1, total: plan.shots.length * 2, shotId: planned.id });
        fileId = await callEngine("clips", planned.id, engines, signal, () => engines.makeMotionClip!({ shot: planned, stillFileId: stored.picture_file_id!, narrationFileId: narration.fileId, seconds: Math.max(planned.seconds, narration.seconds + 0.6) }, { signal }));
      } else {
        const last = plan.shots[plan.shots.length - 1]!, lastStored = productionShots(current).find((shot) => shot.id === last.id);
        const endsOnReveal = i === plan.shots.length - 2 && !!lastStored?.picture_file_id && plan.cast.some((member) => member.reveal_last === true && last.still.toLocaleLowerCase().includes(member.name.toLocaleLowerCase()));
        const styleSentence = (plan as FilmPlan & { style_sentence?: string }).style_sentence?.trim() || undefined;
        fileId = await callEngine("clips", planned.id, engines, signal, () => engines.makeClip({ shot: planned, stillFileId: stored.picture_file_id!, ...(planned.keep_context === true && continuityAnchor ? { anchorStillFileId: continuityAnchor } : {}), styleSentence, lines: shotLines(plan, planned), ...(filmTypeGuide(plan.preset) ? { typeGuide: filmTypeGuide(plan.preset)! } : {}), ...(endsOnReveal ? { endStillFileId: lastStored!.picture_file_id! } : {}) }, { signal }));
      }
      setShotClip(actor.id, productionId, planned.id, fileId);
      if (!faceless && engines.measureClip) { const drift = await engines.measureClip({ stillFileId: stored.picture_file_id!, clipFileId: fileId, seconds: planned.seconds }).catch(() => null); if (drift) console.log(`[film] drift ${planned.id} first ${drift.first} middle ${drift.middle} last ${drift.last}`); }
    }
    const take = productionShots(getMediaProduction(actor, productionId)!).find((shot) => shot.id === planned.id);
    if (!getTakeQaReceipt(productionId, planned.id) && take?.clip_file_id && engines.checkTake) {
      const checked = await callEngine("clips", planned.id, engines, signal, () => engines.checkTake!({ shot: planned, clipFileId: take.clip_file_id! }, { signal }));
      const findings = checked.checked ? checked.findings.map((finding) => ({ code: finding.code, message: finding.message, disposition: finding.level === "serious" ? "problem" as const : "note" as const, ...(typeof finding.at_s === "number" ? { at_s: finding.at_s } : {}) })) : [];
      const problems = findings.filter((finding) => finding.disposition === "problem").length;
      if (problems > 0 && !faceless && take.picture_file_id) {
        // Best of N: more takes of this shot (`takeOf` the first) up to TAKE_RETRIES times; keep the one with the fewest serious findings; every attempt is recorded in one receipt.
        const best = await bestOfN({ actor, productionId, plan, planned, stillFileId: take.picture_file_id, firstClipFileId: take.clip_file_id, firstProblems: problems, engines, signal });
        if (best.problems === 0) setShotClip(actor.id, productionId, planned.id, best.clipFileId);
        const final = recordTakeQaReceipt(productionId, planned.id, { clip_file_id: best.clipFileId, decision: best.problems === 0 ? "accepted" : "rejected", findings: best.problems === 0 ? best.findings : findings, created_at: new Date().toISOString(), attempts: best.attempts } as never);
        if (final?.decision === "rejected") {
          const latest = getMediaProduction(actor, productionId)!;
          const episodes = latest.episodes.map((episode) => ({ ...episode, scenes: episode.scenes.map((scene) => ({ ...scene, shots: scene.shots.map((shot) => shot.id === planned.id ? { ...shot, clip_file_id: null } : shot) })) }));
          updateMediaProduction(actor, productionId, { episodes, clip_file_ids: latest.clip_file_ids.filter((id) => id !== best.clipFileId && id !== take.clip_file_id) });
          throw new FilmStepError("clips", "A shot failed its picture check after more tries. Choose another take before finishing the film.", planned.id);
        }
      } else {
  const receipt = recordTakeQaReceipt(productionId, planned.id, { clip_file_id: take.clip_file_id, decision: findings.some((finding) => finding.disposition === "problem") ? "rejected" : "accepted", findings, created_at: new Date().toISOString() });
        if (receipt?.decision === "rejected") {
          const latest = getMediaProduction(actor, productionId)!;
          const episodes = latest.episodes.map((episode) => ({ ...episode, scenes: episode.scenes.map((scene) => ({ ...scene, shots: scene.shots.map((shot) => shot.id === planned.id ? { ...shot, clip_file_id: null } : shot) })) }));
          updateMediaProduction(actor, productionId, { episodes, clip_file_ids: latest.clip_file_ids.filter((id) => id !== take.clip_file_id) });
          throw new FilmStepError("clips", "A shot failed its picture check. Choose another take before finishing the film.", planned.id);
        }
      }
    }
    current = getMediaProduction(actor, productionId)!;
    engines.onProgress?.({ stage: "clips", done: faceless ? (i + 1) * 2 : i + 1, total: faceless ? plan.shots.length * 2 : plan.shots.length, shotId: planned.id });
  }
  current = getMediaProduction(actor, productionId)!;
  let musicFileId: string | null | undefined = current.music_line_ids[0];
  if (musicFileId && engines.songExists && !engines.songExists(musicFileId)) {
    // FILM-KEEP-01: the saved song is gone; make it again and say so.
    current = updateMediaProduction(actor, productionId, { music_line_ids: current.music_line_ids.slice(1) })!;
    musicFileId = null;
    engines.say?.("The film's song was removed, so I am making it again.");
  }
  // FILM-CRAFT item 2: a captured or home-video type has no score (its profile says music none); the film is cut without a song and no stage is spent on one.
  const scoreWanted = faceless || assemblyFor(plan).music !== "none";
  if (!scoreWanted) musicFileId = null;
  if (!musicFileId && scoreWanted) {
    try {
      musicFileId = await callEngine("music", undefined, engines, signal, () => engines.makeMusic({ brief: faceless ? `${plan.music}, soft and underscoring a narrator` : plan.music, seconds: plan.shots.reduce((sum, shot) => sum + shot.seconds, 0), faceless }, { signal }));
      current = updateMediaProduction(actor, productionId, { music_line_ids: [...current.music_line_ids, musicFileId] })!;
    } catch (error) {
      // A failed song never fails the film: the clips are already made, so the cut is assembled without music and says so.
      if (signal.aborted || faceless || !(error instanceof FilmStepError)) throw error;
      engines.note = "The film is ready, but I couldn't make its music.";
    }
  }
  engines.onProgress?.({ stage: "music", done: 1, total: 1 });
  if (current.finished_cut_file_ids.length === 0) {
    const clips = productionShots(current).filter((shot) => plan.shots.some((p) => p.id === shot.id)).map((shot) => shot.clip_file_id).filter((id): id is string => !!id);
    // FILM-CRAFT item 5: a sound bed per location run. A failed bed never fails the film: that place keeps the clips' own sound.
    const beds: Array<{ fileId: string; start_s: number; seconds: number }> = [];
    if (!faceless && engines.makeBed) {
      for (const bed of bedPlan(plan)) {
        try { beds.push({ fileId: await engines.makeBed({ description: bed.description, seconds: bed.make_seconds }, { signal }), start_s: bed.start_s, seconds: bed.seconds }); }
        catch (error) { if (signal.aborted) throw error; console.error(`[film] sound bed for ${bed.location || "the film"} failed`, error instanceof Error ? error.message : error); }
      }
    }
    const cutId = await callEngine("assemble", undefined, engines, signal, () => engines.assemble({ plan, clipFileIds: clips, musicFileId: musicFileId ?? null, ...(beds.length ? { beds } : {}) }, { signal }));
    engines.onProgress?.({ stage: "assemble", done: 1, total: 1 });
    current = updateMediaProduction(actor, productionId, { finished_cut_file_ids: [...current.finished_cut_file_ids, cutId] })!;
    // VF-CHECK-01: the finished file is checked against the plan; what is wrong goes on the film's own card (the note), and the film stays usable.
    if (!faceless && engines.verifyCut) {
      engines.say?.("Checking the finished film.");
      const verdict = await engines.verifyCut({ plan, cutFileId: cutId, musicMixed: !!musicFileId }, { signal }).catch(() => ({ checked: false, lines: [] as string[], faults: undefined }));
      // FILM-CHECKSILENT-01: a film the check could not read is not a film that passed; say so in one plain line (the film stays usable).
      if (!verdict.checked) verdict.lines = [...verdict.lines, UNCHECKED_LINE];
      if (verdict.lines.length) engines.note = [engines.note, ...verdict.lines].filter(Boolean).join(" ");
      if (verdict.checked && verdict.faults?.length) engines.lastCheck = { cutId, musicFileId: musicFileId ?? null, ...(beds.length ? { beds } : {}), faults: verdict.faults, lines: verdict.lines, entries: verdict.entries ?? verdict.lines.map((line) => ({ line, shots: [] })) };
    }
    engines.onProgress?.({ stage: "keep", done: 1, total: 1 });
  }
  return getMediaProduction(actor, productionId)!;
}

const UNCHECKED_LINE = "This film could not be checked, so play it through before you share it.";

export async function redoShot(input: { actor: PersonRow; productionId: string; plan: FilmPlan; shotId: string; engines: FilmEngines; signal: AbortSignal }): Promise<Production> {
  if (!input.plan.shots.some((shot) => shot.id === input.shotId)) throw new Error("That shot is not in the film plan.");
  clearShotArtifacts(input.actor.id, input.productionId, input.shotId);
  return runFilm(input);
}

export async function changeMusic(input: { actor: PersonRow; productionId: string; plan: FilmPlan; engines: FilmEngines; signal: AbortSignal }): Promise<Production> {
  const current = getMediaProduction(input.actor, input.productionId);
  if (!current || current.owner_person_id !== input.actor.id) throw new Error("That production is not available to you.");
  const updated = updateMediaProduction(input.actor, input.productionId, { music_line_ids: [], finished_cut_file_ids: [] });
  if (!updated) throw new Error("That production is not available to you.");
  return runFilm(input);
}
