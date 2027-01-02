// PERCEPT-23 and HUM-97 stage 2 (rules I1, A1): words heard from a television while it plays, so a turn can know what a person is
// reacting to. They live in this process's memory only, per robot, for 60 seconds: no logging, no database, no file. A turn that used
// them is marked, so its reasoning is not stored and the memory judge never reads it.

/** How long a captured line is kept before it is dropped. */
export const DIALOGUE_KEEP_MS = 60 * 1000;
/** Media counts as playing for this long after it was last heard; words are taken only then. */
export const MEDIA_PLAYING_MS = 30 * 1000;
const KEEP_CHARS = 800;
const MARKED_TURNS = 200;
const MEDIA_SOUND = "music_tv";

const words = new Map<string, Array<{ text: string; at: number }>>();
const markedTurns = new Set<string>();
const mediaTitles = new Map<string, { name: string; kind: "title" | "series"; at: number; source: string }>();

/** Keeps only a named work and its kind in process memory for a single follow-up window. */
export function holdMediaTitle(deviceId: string, name: string, kind: "title" | "series", now = Date.now(), source = ""): void {
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  if (clean) mediaTitles.set(deviceId, { name: clean, kind, at: now, source });
}

export function heldMediaTitle(deviceId: string, now = Date.now(), source?: string): { name: string; kind: "title" | "series" } | null {
  const held = mediaTitles.get(deviceId);
  if (!held || now - held.at >= DIALOGUE_KEEP_MS || (source !== undefined && held.source !== source)) { mediaTitles.delete(deviceId); return null; }
  return { name: held.name, kind: held.kind };
}

export function dropMediaTitle(deviceId: string): void { mediaTitles.delete(deviceId); }

function fresh(deviceId: string, now: number) {
  const kept = (words.get(deviceId) ?? []).filter((line) => now - line.at < DIALOGUE_KEEP_MS);
  while (kept.reduce((n, line) => n + line.text.length, 0) > KEEP_CHARS) kept.shift();
  if (kept.length) words.set(deviceId, kept);
  else words.delete(deviceId);
  return kept;
}

/** The 60 seconds hold even when nothing reads: expired words are cleared for every robot. */
export function sweepMediaWords(now = Date.now()): number {
  for (const deviceId of words.keys()) fresh(deviceId, now);
  return words.size;
}
setInterval(() => sweepMediaWords(), 5_000).unref();

export function keepMediaWords(deviceId: string, text: string, now = Date.now()): void {
  const line = text.replace(/\s+/g, " ").trim().slice(0, KEEP_CHARS);
  if (!line) return;
  words.set(deviceId, [...fresh(deviceId, now), { text: line, at: now }]);
  fresh(deviceId, now);
}

export function mediaWords(deviceId: string, now = Date.now()): Array<{ text: string; ageSeconds: number }> {
  return fresh(deviceId, now).map((line) => ({ text: line.text, ageSeconds: Math.max(0, Math.round((now - line.at) / 1000)) }));
}

export function dropMediaWords(deviceId: string): void {
  words.delete(deviceId);
}

/** What a turn did with the screen: "context" when it only rode along with the prompt, "used" when a tool's result this turn is about it,
 * "aimed" when the head already turned to it. The robot's glance follows from which (robotSourceFollow.ts). The strongest note wins. */
export type ScreenTurn = "context" | "used" | "aimed";
const STRENGTH: Record<ScreenTurn, number> = { context: 0, used: 1, aimed: 2 };
const screenTurns = new Map<string, ScreenTurn>();

export function noteScreenTurn(turnId: string, how: ScreenTurn): void {
  const held = screenTurns.get(turnId);
  if (held && STRENGTH[held] >= STRENGTH[how]) return;
  screenTurns.set(turnId, how);
  if (screenTurns.size > MARKED_TURNS) screenTurns.delete(screenTurns.keys().next().value!);
}

/** The note of a turn, once: asking forgets it, so one turn glances at most once. */
export function takeScreenTurn(turnId: string): ScreenTurn | null {
  const how = screenTurns.get(turnId) ?? null;
  screenTurns.delete(turnId);
  return how;
}

export function markMediaTurn(turnId: string): void {
  markedTurns.add(turnId);
  if (markedTurns.size > MARKED_TURNS) markedTurns.delete(markedTurns.values().next().value!);
}

export function tookMediaTurn(turnId: string): boolean {
  return markedTurns.has(turnId);
}

export function __resetMediaDialogueForTests(): void {
  words.clear();
  markedTurns.clear();
  screenTurns.clear();
  mediaHeardAt.clear();
  mediaTitles.clear();
}

export function mediaPlayingNow(deviceId: string, at = Date.now()): boolean {
  const heard = mediaHeardAt.get(deviceId);
  return heard !== undefined && at - heard < MEDIA_PLAYING_MS;
}

/** How long after a robot last heard a television or music its room still counts as having one on. */
export const MEDIA_HEARD_MS = 2 * 60 * 1000;

const mediaHeardAt = new Map<string, number>();

/** A robot heard a television or music. Only the time is kept, per device, in memory. */
export function noteMediaSound(deviceId: string, kind: string, at = Date.now()): void {
  if (kind === MEDIA_SOUND) mediaHeardAt.set(deviceId, at);
}

/** Whether this robot's room has a television or music on, so its speech may be listened to for a title. */
export function mediaHeardRecently(deviceId: string, at = Date.now()): boolean {
  const heard = mediaHeardAt.get(deviceId);
  return heard !== undefined && at - heard < MEDIA_HEARD_MS;
}
