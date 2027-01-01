// ROBOT-TRACE-01: a switchable, stage-by-stage record of robot turns, so "it did not answer me" can be read back. Off by default.
// It holds no names or record ids (rule 6a): a stage is a name from the spec's closed list, a time offset and short machine tokens. The only
// words are the heard and reply lines of rule 6a's turn record exception, for adult turns, in these files alone. The last MAX_TRACES turns
// younger than MAX_AGE_MS are kept, and switching the setting off deletes them.
import { maskHeardCodes } from "@/lib/house/voiceTurn";
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import type { TurnTrace } from "@maipai/spec/gen/ts/turn-trace.js";
import { nextHlc } from "./hlc";
import { dataDir } from "./paths";
import { getHouseholdSettingValue } from "./settings";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { ROBOT_STAGES } from "./robotTraceStages";
import { makeDir } from "@/lib/classFolders";

export { ROBOT_STAGES };

export type TraceStage = TurnTrace["stages"][number]["stage"];
export interface StageExtra { reason?: string; count?: number }

const MAX_TRACES = 100;
const MAX_STAGES = 64;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_WORDS = 2000;
const SWEEP_MS = 10 * 60 * 1000;
/** Outside the data folder, which only the service account can open, so the owner or an agent can read the record without root. */
export const turnTraceDir = (): string => process.env.MAIPAI_TURN_TRACE_DIR ?? join(dirname(dataDir), "diagnostics");
const storeFile = (): string => join(turnTraceDir(), "robot-turns.json");
export const timelineFile = (): string => join(turnTraceDir(), "robot-turns.txt");

const REASON = /^[a-z0-9_.:-]{1,32}$/;

let traces: TurnTrace[] | null = null;

export const turnTraceOn = (): boolean => getHouseholdSettingValue(TURN_TRACE_KEY) === true;

function load(): TurnTrace[] {
  if (traces) return traces;
  try {
    const parsed = JSON.parse(readFileSync(storeFile(), "utf8")) as { traces?: TurnTrace[] };
    traces = Array.isArray(parsed.traces) ? parsed.traces : [];
  } catch { traces = []; }
  return traces;
}

function writeReadable(path: string, text: string): void {
  const temp = `${path}.tmp`;
  rmSync(temp, { force: true });
  writeFileSync(temp, text, { mode: 0o600 });
  if (process.platform !== "darwin") chmodSync(temp, 0o640);
  renameSync(temp, path);
}

const granted = new Set<string>();
/** The record can hold words, so only the service account and the computer's admins may read it. Granted once on the folder, and each new file
 * inherits it; if the grant fails the files stay service-only. */
function grantAdmins(dir: string): void {
  if (process.platform !== "darwin" || granted.has(dir)) return;
  granted.add(dir);
  try { execFileSync("/bin/chmod", ["+a", "group:admin allow read,file_inherit,only_inherit", dir]); } catch { /* stays 0600 */ }
}

/** SHB-20: another diagnostics file in the same folder, readable by the computer's admins the same way. Never throws. */
export function writeDiagnosticsFile(name: string, text: string): void {
  try {
    makeDir(turnTraceDir(), { recursive: true, mode: 0o755 });
    grantAdmins(turnTraceDir());
    writeReadable(join(turnTraceDir(), name), text);
  } catch { /* diagnostics are disposable */ }
}

function persist(): void {
  try {
    makeDir(turnTraceDir(), { recursive: true, mode: 0o755 });
    chmodSync(turnTraceDir(), 0o755);
    grantAdmins(turnTraceDir());
    writeReadable(storeFile(), JSON.stringify({ traces: load() }));
    writeReadable(timelineFile(), formatTimeline(load()));
  } catch { /* a diagnostic never affects the call */ }
}

function prune(now: number): void {
  const rows = load();
  while (rows.length > MAX_TRACES) rows.shift();
  while (rows.length > 0 && now - Date.parse(rows[0]!.started_at) > MAX_AGE_MS) rows.shift();
}

let sweeper: ReturnType<typeof setInterval> | null = null;

/** Drops turns older than a day even when nothing new is heard, so no words outlive the limit. */
function sweep(now = Date.now()): void {
  if (!turnTraceOn()) { clearTurnTraces(); return; }
  const before = load().length;
  prune(now);
  if (load().length !== before) persist();
}

export function startTurnTraceSweep(): void {
  if (sweeper) return;
  // At once too: after a restart, an old record must not wait for the next turn to be dropped.
  try { sweep(); } catch { /* a diagnostic never affects the hub */ }
  sweeper = setInterval(() => { try { sweep(); } catch { /* a diagnostic never affects the hub */ } }, SWEEP_MS);
  sweeper.unref?.();
}

/** Adds the heard line, or one spoken sentence, to a turn. The caller decides that this turn may keep words (rule 6a: adults only). */
export function noteTurnWords(id: string | null | undefined, kind: "heard" | "reply", text: string): void {
  if (!id || !turnTraceOn()) return;
  const trace = load().find((row) => row.id === id);
  // SHB-03: a bot's spoken unlock code never reaches the trace.
  const line = (kind === "heard" ? maskHeardCodes(text) : text).replace(/\s+/g, " ").trim();
  if (!trace || !line) return;
  trace[kind] = (kind === "reply" && trace.reply ? `${trace.reply} ${line}` : line).slice(0, MAX_WORDS);
  persist();
}

/** The same turns with no words, for anything other than the two local files. */
export const withoutWords = (rows: readonly TurnTrace[]): TurnTrace[] => rows.map(({ heard: _heard, reply: _reply, ...rest }) => rest);

/** Deletes everything recorded. Called when the switch goes off, and whenever a read finds it off. */
export function clearTurnTraces(): void {
  traces = [];
  try {
    rmSync(storeFile(), { force: true });
    rmSync(timelineFile(), { force: true });
  } catch { /* nothing recorded, or nothing we may remove */ }
}

/** A new trace id, or null when tracing is off. */
export function beginTurnTrace(now = Date.now()): string | null {
  if (!turnTraceOn()) return null;
  const id = `tr-${randomBytes(5).toString("hex")}`;
  load().push({ id, surface: "robot", started_at: new Date(now).toISOString(), stages: [], provenance: "home:duplex", hlc: nextHlc() });
  prune(now);
  return id;
}

/** Adds a stage once per trace. A missing id (tracing was off when the turn began) or an unknown one does nothing. */
export function noteTurnStage(id: string | null | undefined, stage: TraceStage, extra: StageExtra = {}, now = Date.now()): void {
  if (!id || !turnTraceOn()) return;
  const trace = load().find((row) => row.id === id);
  if (!trace || trace.stages.length >= MAX_STAGES) return;
  const reason = extra.reason && REASON.test(extra.reason) ? extra.reason : undefined;
  const seen = trace.stages.find((s) => s.stage === stage && s.reason === reason);
  if (seen) {
    // One trace can hold several utterances (a sound with no words, then the line). Until words arrive, the end of speech that counts is
    // the latest one, or `stt_ms` would include the silence between them and read as a slow transcriber.
    if (stage !== "speech_ended" || trace.stages.some((s) => s.stage === "transcribed")) return;
    seen.at_ms = Math.max(0, Math.round(now - Date.parse(trace.started_at)));
    persist();
    return;
  }
  trace.stages.push({
    stage,
    at_ms: Math.max(0, Math.round(now - Date.parse(trace.started_at))),
    ...(reason ? { reason } : {}),
    ...(typeof extra.count === "number" && extra.count >= 0 ? { count: Math.round(extra.count) } : {}),
  });
  persist();
}

export function turnTraces(now = Date.now()): TurnTrace[] {
  if (!turnTraceOn()) { clearTurnTraces(); return []; }
  prune(now);
  return load();
}

const WORDS: Record<TraceStage, string> = {
  audio_received: "Home started getting sound from the robot",
  speech_started: "Home heard someone start to speak",
  speech_ended: "The speaking stopped",
  not_heard: "Home heard a voice but could not make out words",
  transcribed: "Home turned the speech into words",
  addressed: "Home took the line as meant for the robot",
  not_addressed: "Home decided the line was not meant for the robot, so it did not answer",
  dropped: "Home set the line aside and did not answer",
  reply_started: "Home started working on an answer",
  model_first_text: "The model produced its first words",
  voice_first_audio: "The voice made its first sound",
  voice_failed: "The voice could not speak the answer",
  reply_failed: "Home could not finish the answer",
  sent_to_robot: "Home sent the first sound to the robot",
  reply_sent: "Home sent the whole answer to the robot",
  cut: "The answer was cut off",
  robot_received: "The robot received the answer",
  robot_play_started: "The robot started playing it",
  robot_play_finished: "The robot finished playing it",
  robot_action: "The robot moved or changed its face",
};

function line(stage: TurnTrace["stages"][number]): string {
  const extra = [stage.reason ? `reason: ${stage.reason.replace(/_/g, " ")}` : "", stage.count === undefined ? "" : `${stage.count} characters`].filter(Boolean).join(", ");
  return `  +${String(stage.at_ms).padStart(6)} ms  ${WORDS[stage.stage]}${extra ? ` (${extra})` : ""}`;
}

export interface SpeechTimings { stt_ms: number | null; tts_first_audio_ms: number | null }

/** SPEECH-TIMING-01: derived from the stages already recorded, so nothing new is stored. `stt_ms` runs from the end of speech to the
 * final words; `tts_first_audio_ms` from the model's first reply text to the voice's first sound. A missing or out-of-order stage is null. */
export function turnSpeechTimings(trace: Pick<TurnTrace, "stages">): SpeechTimings {
  const at = (stage: TraceStage): number | null => trace.stages.find((s) => s.stage === stage)?.at_ms ?? null;
  const span = (from: TraceStage, to: TraceStage): number | null => {
    const a = at(from); const b = at(to);
    return a === null || b === null || b < a ? null : b - a;
  };
  return { stt_ms: span("speech_ended", "transcribed"), tts_first_audio_ms: span("model_first_text", "voice_first_audio") };
}

/** One block per turn, newest last, in plain words, ending with where it stopped. */
export function formatTimeline(rows: readonly TurnTrace[]): string {
  if (rows.length === 0) return "No robot turns recorded.\n";
  return `${rows.map((trace) => {
    const last = trace.stages.at(-1);
    const end = !last ? "Stopped here: nothing was recorded."
      : last.stage === "robot_play_finished" ? "Finished: the robot played the whole answer."
      : `Stopped here: ${WORDS[last.stage].toLowerCase()}.`;
    const words = [trace.heard ? `  Heard: "${trace.heard}"` : "", trace.reply ? `  Said back: "${trace.reply}"` : ""].filter(Boolean);
    const t = turnSpeechTimings(trace);
    const timing = t.stt_ms === null && t.tts_first_audio_ms === null ? [] : [`  Speech to words: ${t.stt_ms ?? "n/a"} ms; first answer words to first sound: ${t.tts_first_audio_ms ?? "n/a"} ms`];
    return [`Turn ${trace.id}, ${trace.started_at}`, ...words, ...trace.stages.map(line), ...timing, `  ${end}`].join("\n");
  }).join("\n\n")}\n`;
}

const current = new Map<string, string>();
/** The trace of the turn a bot is in now, so work done for that turn elsewhere (a tool call) can add its stages. */
export function setDeviceTurnTrace(deviceId: string, id: string | null | undefined): void {
  if (!id) return;
  if (current.size >= 200 && !current.has(deviceId)) current.delete(current.keys().next().value!);
  current.set(deviceId, id);
}
/** Adds a stage to the turn this bot is in. Nothing when tracing is off or the bot has no turn under way. */
export function noteDeviceTurnStage(deviceId: string | null | undefined, stage: TraceStage, extra: StageExtra = {}): void {
  if (deviceId) noteTurnStage(current.get(deviceId), stage, extra);
}

export function __resetTurnTraceForTests(): void { clearTurnTraces(); traces = null; current.clear(); }
