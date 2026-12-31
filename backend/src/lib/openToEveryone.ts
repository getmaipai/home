// "Open to everyone": a grown-up opens one robot to guests for a while. For that time it answers voices it cannot see (the people gate
// stands aside), and anyone it does not recognize gets chat and general facts only. It ends by itself. Held in memory, so a restart
// closes it. Child gates are unchanged.
import { speakerIsAnonymous } from "@/lib/turnMachine/speaker";
import type { TurnState } from "@/lib/turnMachine/contract";

export const OPEN_MS = 3 * 60 * 60_000;
/** The only tools an unrecognized person may run while the robot is open: general facts, nothing of the household's. */
export const GENERAL_TOOL_IDS = new Set([
  "websearch", "weather", "sports", "news", "math", "convert", "currency", "translate", "joke", "trivia", "book-lookup", "media-lookup",
  "almanac-date", "almanac-time", "almanac-moon", "almanac-holiday", "almanac-onthisday",
]);

const openUntil = new Map<string, number>();

export function openToEveryone(deviceId: string, now = Date.now()): void {
  openUntil.set(deviceId, now + OPEN_MS);
}

export function isOpenToEveryone(deviceId: string, now = Date.now()): boolean {
  return (openUntil.get(deviceId) ?? 0) > now;
}

export function __resetOpenToEveryoneForTests(): void {
  openUntil.clear();
}

/** An unrecognized person speaking to a robot that is open to everyone. */
export function isOpenGuestTurn(state: Pick<TurnState, "surface" | "actor" | "speakerEvidence" | "deviceId">): boolean {
  return state.surface === "robot" && !!state.deviceId && isOpenToEveryone(state.deviceId) && speakerIsAnonymous(state);
}

/** The whole line is the phrase, with the robot's name and "please" allowed around it. */
export function isOpenPhrase(text: string, names: readonly string[]): boolean {
  let line = text.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/gu, " ").trim();
  for (const name of names) if (line.startsWith(`${name.toLowerCase()} `)) line = line.slice(name.length + 1);
  return line.replace(/^please | please$/u, "") === "open to everyone";
}
