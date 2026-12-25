// TURN-LINE-01: one log line per spoken turn on the robot's voice path, with no words and no names: how the turn ended and how long each
// stage took. It exists because a turn that ends in silence left no line at all, so "it did not answer" could not be counted. The session
// stamps the clock at each stage; this module only turns the stamps into the line and a running count.

export type TurnOutcome = "answered" | "dropped-not-addressed" | "dropped-empty" | "dropped-other" | "error" | "timeout";

/** Clock readings in seconds (the session's own clock). A stage that never happened stays undefined. */
export interface TurnStamps { heardAt: number; speechEnd?: number; final?: number; gated?: number; replyStart?: number; firstText?: number; firstAudio?: number; sent?: number }

export interface TurnRecord { outcome: TurnOutcome; reason: string; sttMs?: number; gateMs?: number; modelMs?: number; ttsMs?: number; sendMs?: number; totalMs: number }

const ms = (from: number | undefined, to: number | undefined): number | undefined => (from === undefined || to === undefined ? undefined : Math.max(0, Math.round((to - from) * 1000)));
const SAFE = /[^a-z0-9_.:-]/g;

export function turnRecord(stamps: TurnStamps, outcome: TurnOutcome, reason: string, end: number): TurnRecord {
  const from = stamps.speechEnd ?? stamps.heardAt;
  const rec: TurnRecord = { outcome, reason: reason.toLowerCase().replace(SAFE, "_").slice(0, 32) || "none", totalMs: ms(from, end) ?? 0 };
  const parts: Array<[keyof TurnRecord, number | undefined]> = [
    ["sttMs", ms(stamps.speechEnd, stamps.final)], ["gateMs", ms(stamps.final, stamps.gated)],
    ["modelMs", ms(stamps.replyStart, stamps.firstText)], ["ttsMs", ms(stamps.firstText, stamps.firstAudio)], ["sendMs", ms(stamps.firstAudio, stamps.sent)],
  ];
  for (const [key, value] of parts) if (value !== undefined) (rec as unknown as Record<string, number>)[key] = value;
  return rec;
}

export function turnLine(rec: TurnRecord): string {
  const field = (name: string, value: number | undefined): string => (value === undefined ? "" : ` ${name}=${value}`);
  return `[duplex] turn outcome=${rec.outcome} reason=${rec.reason}${field("stt_ms", rec.sttMs)}${field("gate_ms", rec.gateMs)}${field("model_ms", rec.modelMs)}${field("tts_ms", rec.ttsMs)}${field("send_ms", rec.sendMs)} total_ms=${rec.totalMs}`;
}

const counts = new Map<string, number>();
/** How many turns ended each way since the hub started, as `outcome` or `outcome:reason`. For a bench or a diagnostic read; never sent anywhere. */
export const turnOutcomeCounts = (): Record<string, number> => Object.fromEntries(counts);
export const resetTurnOutcomeCounts = (): void => counts.clear();

/** Logs the line and counts it. */
export function reportTurn(rec: TurnRecord, sink: (line: string) => void = (line) => console.info(line)): void {
  for (const key of [rec.outcome, `${rec.outcome}:${rec.reason}`]) counts.set(key, (counts.get(key) ?? 0) + 1);
  sink(turnLine(rec));
}
