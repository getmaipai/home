// VF-CHECK-01 (Home half): after a film is exported, the Stack's `media.verify` job checks the FINISHED file against the film's own shot
// list (picture not black or frozen, sound where a shot needs it, no shot carrying another shot's sound, each spoken line heard once in its
// own shot). Home runs nothing itself (E3): it builds the shot list, passes its one rule table (CLIP_RULES) in `rules`, and turns the
// Stack's verdict into plain lines for the film's own card (S6: the progress note, no new status surface). The check is advisory: a Stack
// that cannot answer, a remote Stack or a result whose length does not match the plan means "not checked", never "passed" and never a failure.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { newFileId } from "@/lib/id";
import { CLIP_RULES } from "@/lib/videos/frameCheck";
import { creditsSecondsFor, SEAM_SECONDS, titleCardText, titleSecondsFor } from "@/lib/videos/editPlan";
import { getStackClient, isRemoteStackSelected } from "@/lib/stackEngine";
import { stageClipForStack } from "@/lib/videos/stackEdit";
import type { FilmPlan } from "@/lib/films/plan";
import { shotText } from "./lines";
import { musicProblem, realismFor } from "./realismRules";
import { makeDir } from "@/lib/classFolders";

export interface VerifyShot { id: string; start_s: number; end_s: number; kind: "moving"; line?: string; /** How the picture joins the shot before it; absent is a hard cut (the first shot has none). */ join?: "blend" }
export interface FilmShotList { shots: VerifyShot[]; /** Where the plan says the picture ends, before the credits. */ picture_end_s: number; total_s: number }

/** The shot windows of an exported film, from the plan: the title card first, then each kept shot, each seam but a cut overlapping by the blend length. */
export function filmShotList(plan: Pick<FilmPlan, "shots" | "cast" | "title" | "summary" | "title_card" | "credits_card" | "credits">): FilmShotList {
  const kept = plan.shots.filter((shot) => (shot as { kept?: boolean }).kept !== false);
  let at = plan.title_card === false ? 0 : titleSecondsFor(titleCardText(plan.title, plan.summary));
  const shots: VerifyShot[] = [];
  kept.forEach((shot, i) => {
    if (i > 0 && (shot.transition ?? "cut") !== "cut") at -= SEAM_SECONDS;
    const blended = i > 0 && (shot.transition ?? "cut") !== "cut";
    shots.push({ id: shot.id, start_s: Math.round(at * 100) / 100, end_s: Math.round((at + shot.seconds) * 100) / 100, kind: "moving", ...(shotText(plan, shot) ? { line: shotText(plan, shot) } : {}), ...(blended ? { join: "blend" as const } : {}) });
    at += shot.seconds;
  });
  const credits = plan.credits_card === false ? 0 : creditsSecondsFor(plan.credits?.length ?? 1);
  return { shots, picture_end_s: Math.round(at * 100) / 100, total_s: Math.round((at + credits) * 100) / 100 };
}

interface Check { check: string; status: string; shot_id?: string; other_shot_id?: string; value?: number | string; at_s?: number; end_s?: number }
export interface VerifyReply { verdict: "pass" | "fail" | "incomplete"; checks: Check[]; file: { duration_s: number | null } }
/** VF-REPAIR-01 slice 1: the faults the repair rule acts on, by shot id. `no_speech`: no speech or no sound where a line is expected; `copied_sound`: the shot carries another shot's sound (or its line is heard in another shot); `frozen`, `black`: the picture. Everything else stays a plain line only. */
export type FilmFaultKind = "no_speech" | "copied_sound" | "frozen" | "black";
export interface FilmFault { shot_id: string; kind: FilmFaultKind }
export interface FilmVerdict { checked: boolean; lines: string[]; /** The same lines with the shots each is about (present when checked). */ entries?: VerdictEntry[]; /** Present when checked; empty when nothing the repair rule acts on failed. */ faults?: FilmFault[] }

/** The faults of a reply that the repair rule acts on, each once per shot and kind, in shot order. */
export function faultsOf(reply: VerifyReply, shotIds: string[]): FilmFault[] {
  const out: FilmFault[] = [];
  const add = (shot_id: string | undefined, kind: FilmFaultKind) => { if (shot_id && shotIds.includes(shot_id) && !out.some((f) => f.shot_id === shot_id && f.kind === kind)) out.push({ shot_id, kind }); };
  for (const c of reply.checks) {
    if (c.status !== "fail") continue;
    if (c.check === "sound.copied") { add(c.shot_id, "copied_sound"); add(c.other_shot_id, "copied_sound"); }
    else if (c.check === "speech.line" && c.other_shot_id) add(c.shot_id, "copied_sound");
    else if (c.check === "speech.line" && c.value === 0) add(c.shot_id, "no_speech");
    else if (c.check === "sound.silent") add(c.shot_id, "no_speech");
    else if (c.check === "picture.frozen") add(c.shot_id, "frozen");
    else if (c.check === "picture.black") add(c.shot_id, "black");
  }
  return out.sort((a, b) => shotIds.indexOf(a.shot_id) - shotIds.indexOf(b.shot_id));
}
const AGAIN = "Render that shot again.";
const sec = (value?: number): string => `${Math.round((value ?? 0) * 10) / 10} seconds`;

/** One card line and the shots (by id) it is about, so a repair that settles those shots can drop exactly that line and keep the rest. */
export interface VerdictEntry { line: string; shots: string[] }

/** The film's card lines for a verdict, by shot number in the film, each with the shots it is about. Plain words, what is wrong and what to do. */
export function verdictEntries(reply: VerifyReply, shotIds: string[], plan?: Pick<FilmPlan, "preset">): VerdictEntry[] {
  const n = (id?: string): number => shotIds.indexOf(id ?? "") + 1;
  const out: VerdictEntry[] = [];
  const push = (line: string, ...shots: Array<string | undefined>) => { if (!out.some((entry) => entry.line === line)) out.push({ line, shots: shots.filter((id): id is string => !!id) }); };
  // Shots that share sound form groups (3 and 4, 4 and 5 make one group of 3, 4 and 5): one line per group, not one per pair.
  const group = new Map<number, number>(); const find = (x: number): number => group.get(x) === undefined || group.get(x) === x ? x : find(group.get(x)!);
  for (const c of reply.checks) if (c.status === "fail" && c.check === "sound.copied") { const a = n(c.shot_id), b = n(c.other_shot_id); if (a && b) { if (!group.has(a)) group.set(a, a); if (!group.has(b)) group.set(b, b); group.set(find(a), find(b)); } }
  const members = new Map<number, number[]>(); for (const x of group.keys()) { const r = find(x); members.set(r, [...(members.get(r) ?? []), x]); }
  for (const list of [...members.values()].map((m) => m.sort((p, q) => p - q)).sort((p, q) => p[0]! - q[0]!)) {
    const names = list.length === 2 ? `${list[0]} and ${list[1]}` : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
    push(`Shots ${names} carry the same sound. Render them again.`, ...list.map((number) => shotIds[number - 1]));
  }
  for (const c of reply.checks.filter((item) => item.status === "fail" && item.check !== "sound.copied")) {
    const a = n(c.shot_id), b = n(c.other_shot_id);
    if (c.check === "speech.line") {
      if (b) push(`Shot ${a}: its line is heard in shot ${b} instead. Render shot ${a} again.`, c.shot_id, c.other_shot_id);
      else if (typeof c.value === "number" && c.value >= 2) push(`Shot ${a}: its line is heard twice. ${AGAIN}`, c.shot_id);
      else if (c.value === 0) push(`Shot ${a}: no speech is heard where a line is expected. ${AGAIN}`, c.shot_id);
      else push(`Shot ${a}: the words heard are not the line. ${AGAIN}`, c.shot_id);
    } else if (c.check === "sound.silent") push(`Shot ${a}: there is no sound where sound is expected. ${AGAIN}`, c.shot_id);
    else if (c.check === "sound.quiet") push(`Shot ${a} is much quieter than the others. ${AGAIN}`, c.shot_id);
    else if (c.check === "picture.black") push(a ? `Shot ${a}: the picture goes black. ${AGAIN}` : "Part of the film is black. Render the film again.", c.shot_id);
    else if (c.check === "picture.frozen") push(a ? `Shot ${a}: the picture stops moving. ${AGAIN}` : "Part of the film stops moving. Render the film again.", c.shot_id);
    else if (c.check === "shape.fps") push(`The frame rate is ${c.value}, not the ${realismFor(plan ?? {}).fps ?? "expected"} this kind of film uses. Make the film again.`);
    else if (c.check.startsWith("shape.")) push("The finished film is not the size or length that was asked for. Make it again.");
    else if (c.check === "sound.digital_silence") push(`The sound is dead silent from ${sec(c.at_s)} to ${sec(c.end_s)}; a real room is never that quiet. Add room sound or make the film again.`);
    else if (c.check === "sound.cut_step") push(`The sound level jumps ${c.value} dB at the cut at ${sec(c.at_s)}. Even out the sound or make that shot again.`);
    else if (c.check === "sound.loudness_target") push(`The whole film is at ${c.value} LUFS, which is off for this kind of film. Make it louder or quieter to suit.`);
    else if (c.check === "sound.true_peak") push(`The sound peaks too high (${c.value} dBFS) and may clip. Turn the sound down.`);
    else if (c.check === "picture.cut_times") push(`The plan has a hard cut at ${sec(c.at_s)}, but the picture blends or holds there. Make the film again with a straight cut.`);
    else if (c.check === "picture.motion") push(a ? `Shot ${a}: the camera moves in a way this kind of film should not. ${AGAIN}` : "The camera moves in a way this kind of film should not.", c.shot_id);
  }
  // Information, never a fault: shots of one length feel mechanical, said only when the type declares a minimum spread.
  const minSpread = realismFor(plan ?? {}).realism.rhythm?.min_spread;
  for (const c of reply.checks) if (c.check === "rhythm.lengths" && c.status === "info" && minSpread !== undefined && typeof c.value === "number" && c.value < minSpread) push("Every shot is about the same length, which can feel mechanical. Vary the shot lengths if you can.");
  return out;
}

/** The card lines alone (see `verdictEntries`). */
export function verdictLines(reply: VerifyReply, shotIds: string[], plan?: Pick<FilmPlan, "preset">): string[] { return verdictEntries(reply, shotIds, plan).map((entry) => entry.line); }

export interface VerifyDeps {
  submit(input: Record<string, unknown>): Promise<{ id: string; state: string; result?: unknown }>;
  job(id: string): Promise<{ id: string; state: string; result?: unknown }>;
  sleep(ms: number): Promise<void>;
  remote(): boolean;
}
const realDeps = (): VerifyDeps => ({
  submit: (input) => getStackClient().submitJob({ kind: "media.verify", input }) as Promise<{ id: string; state: string; result?: unknown }>,
  job: (id) => getStackClient().job(id) as Promise<{ id: string; state: string; result?: unknown }>,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  remote: isRemoteStackSelected,
});
const DEADLINE_MS = 10 * 60_000, POLL_MS = 1000, DURATION_SLACK_S = 2;

/** The one verify call: submit, poll with a deadline, read the reply, and turn it into plain lines. `total_s` is where the shot windows say the file ends; a file of another length is "not checked". Never throws. */
async function verifyAtPath(input: { path: string; shots: Array<{ id: string; start_s: number; end_s: number; kind: "moving" | "held_still"; line?: string; join?: "blend" }>; total_s: number; has_audio: boolean; signal?: AbortSignal; /** The finished film only: what its type declares (item 8) and whether the pipeline mixed music in. */ plan?: Pick<FilmPlan, "preset">; musicMixed?: boolean }, deps: VerifyDeps): Promise<FilmVerdict> {
  const unchecked: FilmVerdict = { checked: false, lines: [] };
  try {
    if (deps.remote()) return unchecked;
    const declared = input.plan ? realismFor(input.plan) : null;
    const expectShots = input.shots.map(({ id, start_s, end_s, kind, line, join }) => ({ id, start_s, end_s, kind, ...(line ? { line } : {}), ...(join ? { join } : {}), ...(declared?.camera ? { camera: declared.camera } : {}) }));
    const rules = { blackLuma: CLIP_RULES.blackLuma, blackSeconds: CLIP_RULES.blackSeconds, frozenDiff: CLIP_RULES.frozenDiff, frozenSeconds: CLIP_RULES.frozenSeconds };
    let job = await deps.submit({ path: input.path, expect: { shots: expectShots, has_audio: input.has_audio, ...(declared ? { realism: declared.realism, ...(declared.fps ? { fps: declared.fps } : {}) } : {}) }, rules });
    const deadline = Date.now() + DEADLINE_MS;
    while (["queued", "running", "paused", "stalled"].includes(job.state)) {
      if (Date.now() > deadline || input.signal?.aborted) return unchecked;
      await deps.sleep(POLL_MS);
      job = await deps.job(job.id);
    }
    const reply = job.state === "done" ? job.result as VerifyReply | undefined : undefined;
    if (!reply || !Array.isArray(reply.checks)) return unchecked;
    // The shot windows come from the plan. If the finished file's length is not what the plan adds up to, the windows are not trustworthy
    // and a per-shot finding could be wrong, so the film is reported as not checked rather than wrongly failed.
    const actual = reply.file?.duration_s;
    if (typeof actual !== "number" || Math.abs(actual - input.total_s) > DURATION_SLACK_S) return unchecked;
    const ids = input.shots.map((s) => s.id);
    const entries = verdictEntries(reply, ids, input.plan);
    const music = input.plan ? musicProblem(input.plan, input.musicMixed === true) : null;
    if (music) entries.push({ line: music, shots: [] });
    return { checked: true, lines: entries.map((entry) => entry.line), entries, faults: faultsOf(reply, ids) };
  } catch {
    return unchecked;
  }
}

/** Asks the Stack to verify a finished film file at `path` (a path the Stack may read). Never throws. */
export async function verifyFinishedFilm(input: { path: string; plan: Parameters<typeof filmShotList>[0] & Pick<FilmPlan, "preset">; signal?: AbortSignal; musicMixed?: boolean }, deps: VerifyDeps = realDeps()): Promise<FilmVerdict> {
  const list = filmShotList(input.plan);
  return verifyAtPath({ path: input.path, shots: list.shots, total_s: list.total_s, has_audio: true, signal: input.signal, plan: input.plan, ...(input.musicMixed !== undefined ? { musicMixed: input.musicMixed } : {}) }, deps);
}

/** A rough cut's own check (the voiced storyboard): its shot windows and lines come from the Stack's result, not the plan. A shot with no motion holds still, so it is exempt from the frozen check. */
export async function verifyRoughCutFile(input: { path: string; shots: Array<{ id: string; start_s: number; end_s: number; held_still: boolean; line?: string }>; total_s: number; has_audio: boolean; signal?: AbortSignal }, deps: VerifyDeps = realDeps()): Promise<FilmVerdict> {
  return verifyAtPath({ ...input, shots: input.shots.map(({ held_still, ...rest }) => ({ ...rest, kind: held_still ? "held_still" as const : "moving" as const })) }, deps);
}

/** VF-REPAIR-01 slice 1: one shot's own stored clip, checked alone (its picture, its sound, its line heard), so a fault in the cut can be told from a fault in the clip. `unchecked` when the Stack cannot answer or the clip's length is not the shot's. */
export async function verifyShotClipBytes(bytes: Uint8Array, shot: { id: string; seconds: number; text?: string }, signal?: AbortSignal, deps?: VerifyDeps): Promise<FilmVerdict> {
  const line = shot.text?.trim();
  return withStagedFile(bytes, (path) => verifyAtPath({ path, shots: [{ id: shot.id, start_s: 0, end_s: shot.seconds, kind: "moving", ...(line ? { line } : {}) }], total_s: shot.seconds, has_audio: !!line, signal }, deps ?? realDeps()));
}

/** Stages a rough cut's bytes where the Stack can read them, verifies, cleans up. */
export async function verifyRoughCutBytes(bytes: Uint8Array, input: Omit<Parameters<typeof verifyRoughCutFile>[0], "path">, deps?: VerifyDeps): Promise<FilmVerdict> {
  return withStagedFile(bytes, (path) => verifyRoughCutFile({ ...input, path }, deps));
}

async function withStagedFile(bytes: Uint8Array, use: (path: string) => Promise<FilmVerdict>): Promise<FilmVerdict> {
  const tmp = join(dataDir, "tmp", "film-verify"); const file = join(tmp, `${newFileId()}.mp4`);
  try {
    makeDir(tmp, { recursive: true, mode: 0o700 });
    writeFileSync(file, bytes, { mode: 0o600 });
    const staged = await stageClipForStack(file);
    if (!staged) return { checked: false, lines: [] };
    try { return await use(staged.path); } finally { staged.cleanup(); }
  } catch { return { checked: false, lines: [] }; } finally { rmSync(file, { force: true }); }
}

/** Stages the finished film's bytes where the Stack can read them, verifies, cleans up. */
export async function verifyFinishedFilmBytes(bytes: Uint8Array, plan: Parameters<typeof filmShotList>[0] & Pick<FilmPlan, "preset">, signal?: AbortSignal, deps?: VerifyDeps, musicMixed?: boolean): Promise<FilmVerdict> {
  return withStagedFile(bytes, (path) => verifyFinishedFilm({ path, plan, signal, ...(musicMixed !== undefined ? { musicMixed } : {}) }, deps));
}
