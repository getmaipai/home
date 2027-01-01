// SHB-20: what each house tool call did, as fixed codes and counts only. The hub's logs and database are closed to the account that
// maintains it, so a failed "turn off the light" could not be diagnosed. This file says which step failed. It never holds a device
// name, a room, an address or a word anyone said or typed. It is written only while the turn trace setting is on.
import { turnTraceOn, writeDiagnosticsFile } from "@/lib/robotTurnTrace";

export type HouseCallTrace = { surface: "bot" | "person"; action: string; steps: string[] };
const CODE = /^[a-z0-9_.:=+-]{1,96}$/;
const KEEP = 200;
let lines: string[] = [];

export const newHouseCallTrace = (surface: "bot" | "person", action: string): HouseCallTrace => ({ surface, action: CODE.test(action) ? action : "other", steps: [] });
/** Adds one step. Anything that is not a short fixed code is dropped, so a name or a sentence can never be written. */
export function step(trace: HouseCallTrace | undefined, code: string): void { if (trace && CODE.test(code)) trace.steps.push(code); }
export function houseCallLine(trace: HouseCallTrace, at: Date): string { return `${at.toISOString()} ${trace.surface} ${trace.action} ${trace.steps.join(" ") || "no_steps"}`; }
export function noteHouseCall(trace: HouseCallTrace, at = new Date(), on: () => boolean = turnTraceOn, write: (name: string, text: string) => void = writeDiagnosticsFile): void {
  try {
    if (!on()) return;
    lines = [...lines, houseCallLine(trace, at)].slice(-KEEP);
    write("house-calls.txt", `${lines.join("\n")}\n`);
  } catch { /* diagnostics are disposable */ }
}
export function __resetHouseCallsForTests(): void { lines = []; }
