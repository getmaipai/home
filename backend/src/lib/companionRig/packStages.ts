// COMP-23: the progressive stages of a pack job, as pure functions over the job's own records. Nothing here touches a file, the Stack or a model.
//   1. Idle ready      the procedural idle loop (seconds); installed and playable on its own.
//   2. Talking ready   stylised characters get drawn mouth shapes A-H (words lip sync through the player's cues); a photo human speaks with a gentle
//                      head nod until a lip-sync provider exists; a character with no usable mouth speaks with a gentle body pulse.
//   3. Improving       the existing quality pass (the video model); it replaces the installed pack when it is ready.
// A finished stage is never undone by a later one: a stage that fails leaves the pack the earlier stage installed.

/** How the pack job treats the picture: a photo of a person (idle only, a nod while speaking, real lip sync later) or a stylised character (drawn mouths). */
export type Treatment = "photo_human" | "stylised";
/** Where the call came from: the face check, the person's own correction, or what they said the picture is when the check could not run. */
export type TreatmentSource = "landmarks" | "no_face" | "override" | "asked" | "check_unavailable";
export interface Classification { treatment: Treatment; source: TreatmentSource; /** One plain sentence recording why, kept on the job. */ reason: string }

/** What the face check (the Stack's landmark gate on the 480 rest picture) answered: landmarks, no face, or it could not run. */
export type GateResult = { kind: "ok"; landmarks: unknown | null } | { kind: "down" };

export const REASON_LANDMARKS = "The face check found a face with landmarks, so the picture is treated as a photo of a person.";
export const REASON_NO_FACE = "The face check found no face, so the picture is treated as a drawn or stylised character.";
export const REASON_OVERRIDE_PHOTO = "Treated as a photo of a person, as asked.";
export const REASON_OVERRIDE_STYLISED = "Treated as a drawn or stylised character, as asked.";
export const REASON_ASKED_PHOTO = "Treated as a photo of a person (the picture was chosen as a photo and the face check was not used).";
export const REASON_ASKED_STYLISED = "Treated as a drawn or stylised character (the picture was chosen as a drawing).";
export const REASON_UNAVAILABLE = "The face check was not available, so the picture is treated as a photo of a person, as chosen. Use Treat as drawn if that is wrong.";

/**
 * The one decision: photo human or stylised. Pure over the gate's answer. A photo face returns landmarks and a stylised character returns no face (measured on two
 * pictures only: a synthetic human passed and a felt frog failed), so the call carries its reason and `treatAs` lets a person correct a wrong one.
 * `gate` is null when the check was not run (the picture was chosen as a drawing, or the person already said what it is).
 */
export function classifyCharacter(input: { asked: "photo" | "stylised"; gate: GateResult | null; treatAs?: Treatment | null }): Classification {
  if (input.treatAs === "photo_human") return { treatment: "photo_human", source: "override", reason: REASON_OVERRIDE_PHOTO };
  if (input.treatAs === "stylised") return { treatment: "stylised", source: "override", reason: REASON_OVERRIDE_STYLISED };
  if (input.asked === "stylised") return { treatment: "stylised", source: "asked", reason: REASON_ASKED_STYLISED };
  if (!input.gate) return { treatment: "photo_human", source: "asked", reason: REASON_ASKED_PHOTO };
  if (input.gate.kind === "down") return { treatment: "photo_human", source: "check_unavailable", reason: REASON_UNAVAILABLE };
  return input.gate.landmarks ? { treatment: "photo_human", source: "landmarks", reason: REASON_LANDMARKS } : { treatment: "stylised", source: "no_face", reason: REASON_NO_FACE };
}

/** How the character speaks once it can: drawn mouths, a gentle head nod, or a gentle body pulse (the speak clip carries the nod or pulse). */
export type SpeechCue = "mouth" | "nod" | "pulse";
/** A photo human nods (stepped mouths look wrong on a real face); a stylised character with a usable mouth gets drawn mouths; without a mouth it pulses. */
export function speechCueFor(treatment: Treatment, mouthFound: boolean): SpeechCue {
  if (treatment === "photo_human") return "nod";
  return mouthFound ? "mouth" : "pulse";
}

// ---------------------------------------------------------------- the chips the screen shows

export type ChipId = "idle" | "talking" | "improving";
export type ChipState = "pending" | "working" | "ready" | "failed" | "unavailable";
/** Why a chip is in a state the person should be told about: the screen turns each code into a plain, translated line. */
export type ChipWhy = "no_mouth_pulse" | "photo_nod" | "no_lip_sync" | "waiting_for_you" | "not_started" | "kept_earlier" | "stack_waiting" | "setting_up" | "needs_yes";
export interface StageChip {
  id: ChipId; state: ChipState;
  /** True when the person can look at what this stage made (the installed pack plays it). */
  viewable: boolean;
  /** 0 to 100 while the stage works and knows how far it is; null otherwise. */
  progress: number | null;
  why: ChipWhy | null;
  /** The failure's own plain sentence (what went wrong and what to do), when failed. */
  detail: string | null;
  /** How the character speaks (set on the talking chip once known). */
  cue: SpeechCue | null;
  /** The typed reason a failed talking stage gives (no_face, busy, memory, gate, timeout, no_voice, failed): the screen says it in the person's language. Null otherwise. */
  code: string | null;
}

type StageStatus = "pending" | "running" | "waiting" | "done" | "failed";
/** The slice of a job record the chips read (the full record is not needed, so this stays testable). */
export interface ChipSource {
  mode: "preview" | "full"; status: "running" | "waiting_approval" | "failed" | "cancelled" | "done"; stage: string | null; waiting_for: "A" | "B" | "C" | null;
  stages: Record<string, { status: StageStatus; reasons: string[]; report: Record<string, unknown> | null }>;
  instantInstalled: boolean; installDone: boolean; percent: number;
  cue: SpeechCue | null;
}
const QUALITY_STAGES = ["source", "clips", "track", "shapes", "emotion", "assemble", "validate", "install"] as const;

const reasonLine = (s: { reasons: string[] } | undefined): string | null => s?.reasons?.length ? s.reasons.join(" ") : null;

/** The three chips, in order, for one job. */
export function stageChips(src: ChipSource): StageChip[] {
  const idleStage = src.stages.instant, talkStage = src.stages.talking;
  const chip = (id: ChipId, state: ChipState, extra: Partial<StageChip> = {}): StageChip => ({ id, state, viewable: false, progress: null, why: null, detail: null, cue: null, code: null, ...extra });
  const quality = QUALITY_STAGES.map((s) => src.stages[s]);
  const anyFailed = quality.find((s) => s?.status === "failed");
  const talkReport = talkStage?.report ?? null, cue = (typeof talkReport?.cue === "string" ? talkReport.cue : src.cue) as SpeechCue | null;

  // 3. Improving: the quality pack replaces the installed pack when its install stage is done.
  let improving: StageChip;
  if (src.mode === "full" && src.installDone) improving = chip("improving", "ready", { viewable: true });
  else if (src.mode === "full" && src.status === "failed" && anyFailed) improving = chip("improving", "failed", { detail: reasonLine(anyFailed), why: "kept_earlier", viewable: src.instantInstalled });
  else if (src.mode === "full" && src.status === "waiting_approval") improving = chip("improving", "working", { why: "waiting_for_you", progress: src.percent });
  else if (src.mode === "full" && src.status === "running") improving = chip("improving", "working", { progress: src.percent, ...(quality.some((s) => s?.status === "waiting") ? { why: "stack_waiting" as const } : {}) });
  else improving = chip("improving", "pending", { why: "not_started" });
  // The quality pack holds the idle loop and the real mouths: both earlier stages are simply ready once it is installed.
  if (improving.state === "ready") return [chip("idle", "ready", { viewable: true }), chip("talking", "ready", { viewable: true, cue: "mouth" }), improving];

  // 1. Idle ready
  const idle = src.instantInstalled ? chip("idle", "ready", { viewable: true })
    : idleStage?.status === "failed" ? chip("idle", "failed", { detail: reasonLine(idleStage) })
    : idleStage?.status === "running" || idleStage?.status === "waiting" ? chip("idle", "working", idleStage.status === "waiting" ? { why: "stack_waiting" } : {})
    : chip("idle", "pending");

  // 2. Talking ready
  let talking: StageChip;
  if (!src.instantInstalled) talking = chip("talking", "pending", { cue });
  else if (talkStage?.status === "running" || talkStage?.status === "waiting") talking = chip("talking", "working", { cue, viewable: true, progress: typeof talkReport?.progress === "number" ? Math.max(0, Math.min(100, Math.round(talkReport.progress))) : null, ...(talkStage.status === "waiting" ? { why: "stack_waiting" as const } : talkReport?.setup === true ? { why: "setting_up" as const } : {}) });
  else if (talkStage?.status === "failed") talking = chip("talking", "failed", { cue, viewable: true, detail: reasonLine(talkStage), why: "kept_earlier", code: typeof talkReport?.code === "string" ? talkReport.code : null });
  else if (talkStage?.status === "done" && talkReport?.unavailable === true) talking = chip("talking", "unavailable", { cue, viewable: true, why: talkReport?.needs_yes === true ? "needs_yes" : "no_lip_sync" });
  else if (talkStage?.status === "done") talking = chip("talking", "ready", { cue, viewable: true, ...(cue === "pulse" ? { why: "no_mouth_pulse" as const } : cue === "nod" && talkReport?.lipSync !== true ? { why: "photo_nod" as const } : {}) });
  else talking = chip("talking", "pending", { cue });
  return [idle, talking, improving];
}

// ---------------------------------------------------------------- the per-state list (room for the state presets)

/** The six states a pack can carry a clip for. A sibling worker's per-state motion presets plug in here: each preset becomes one entry with source `procedural`. */
export const STATE_KEYS = ["idle", "thinking", "listening", "speaking", "happy", "surprised"] as const;
export type StateKey = (typeof STATE_KEYS)[number];
export interface StateEntry {
  key: StateKey; label: string;
  status: "ready" | "making" | "failed" | "not-made";
  /** `procedural` was made by code in seconds; `video` came from the video model's quality pass. */
  source: "procedural" | "video";
}
const STATE_LABELS: Record<StateKey, string> = { idle: "Idle", thinking: "Thinking", listening: "Listening", speaking: "Speaking", happy: "Happy", surprised: "Surprised" };
/** The state list for a job, from its chips: what each state's clip is today. Happy and surprised have no clip until the presets make one. */
export function stateList(chips: StageChip[]): StateEntry[] {
  const [idle, , improving] = chips;
  const made: StateKey[] = ["idle", "thinking", "listening", "speaking"];
  return STATE_KEYS.map((key): StateEntry => {
    const label = STATE_LABELS[key];
    if (!made.includes(key)) return { key, label, status: "not-made", source: "procedural" };
    if (improving?.state === "ready") return { key, label, status: "ready", source: "video" };
    if (idle?.state === "ready") return { key, label, status: "ready", source: "procedural" };
    if (idle?.state === "working") return { key, label, status: "making", source: "procedural" };
    if (idle?.state === "failed") return { key, label, status: "failed", source: "procedural" };
    return { key, label, status: "not-made", source: "procedural" };
  });
}
