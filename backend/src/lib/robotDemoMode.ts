// Always listening (demo mode) for a robot: a spoken command ("start always listening", "keep listening", "demo mode on") lets people
// talk without saying its name, and another ("stop listening", "only answer when I say your name", "demo mode off") puts the addressed rule
// back. It is a flag in memory per robot, never saved, and it ends when the
// robot sleeps. The peeling approach mirrors parseRobotCommand in robotCommands.ts.

import { nameVariants } from "@/lib/robotAddressed";
import { getDeviceSettingValue } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";

export type DemoWant = "on" | "off";

const LEAD_INS = ["from now on", "you can", "can you", "could you", "would you", "will you", "all right", "alright", "okay", "please", "just", "hey", "ok", "so", "um", "uh"];
const TAILS = ["from now on", "for me", "for us", "please", "thanks", "thank you", "now", "then", "again"];

const byLength = (phrases: string[]) => [...phrases].sort((a, b) => b.length - a.length);

function leading(words: string[], phrases: string[]): number {
  for (const phrase of phrases) {
    const parts = phrase.split(" ");
    if (parts.length <= words.length && parts.every((p, i) => words[i] === p)) return parts.length;
  }
  return 0;
}

// Whole remarks only, after the lead-ins and the name come off: "stop listening to that song" is talk, not a command.
const DEMO_ON = "(turn|switch) on (the )?demo mode|(turn|switch) (the )?demo mode on|demo mode on|(start|enter|begin) (the )?demo mode|go (in|into|to) (the )?demo mode";
const LISTEN_ON = "(start|begin) (always listening|listening all the time)|(turn|switch) on always listening|(turn|switch) always listening on|always listening( mode)? on"
  + "|(keep|stay) (on )?listening( to (me|us))?|dont stop listening( to (me|us))?|always (listen|be listening)|listen all the time";
const DEMO_OFF = "(turn|switch) off (the )?demo mode|(turn|switch) (the )?demo mode off|demo mode off|(stop|exit|end|leave|quit) (the )?demo mode|(get|go) out of (the )?demo mode";
// "when I say Reachy" has lost the name by the time it gets here.
const LISTEN_OFF = "stop (always )?listening( all the time)?|(turn|switch) off always listening|(turn|switch) always listening off|always listening( mode)? off"
  + "|only (answer|respond|reply|talk|listen)( (to )?(me|us))? (when|if) (i|we) (say|use)( your name)?";
const ON_RE = new RegExp(`^(${DEMO_ON}|${LISTEN_ON})$`);
const OFF_RE = new RegExp(`^(${DEMO_OFF}|${LISTEN_OFF})$`);

/** The demo mode command a remark is, or null. Pure; never touches the robot. */
export function parseDemoCommand(text: string, names: string[] = ["reachy"]): DemoWant | null {
  const called = nameVariants(names.length > 0 ? names : ["reachy"], text);
  const leads = byLength([...LEAD_INS, ...called]);
  const tails = byLength([...TAILS, ...called].map((phrase) => phrase.split(" ").reverse().join(" ")));
  let words = text
    .toLowerCase()
    .replace(/'/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
  if (words.length === 0 || words.length > 12) return null;
  for (;;) {
    const head = leading(words, leads);
    if (head > 0) words = words.slice(head);
    const tail = leading([...words].reverse(), tails);
    if (tail > 0) words = words.slice(0, words.length - tail);
    if (head === 0 && tail === 0) break;
  }
  const core = words.join(" ");
  if (!core) return null;
  if (ON_RE.test(core)) return "on";
  if (OFF_RE.test(core)) return "off";
  return null;
}

const active = new Set<string>();

/** True while this robot is in demo mode. In memory only, never saved. */
export function demoModeOn(deviceId: string): boolean {
  return active.has(deviceId);
}

export function setDemoMode(deviceId: string, on: boolean): void {
  if (on) active.add(deviceId);
  else active.delete(deviceId);
}

/** Ends demo mode when the robot reports that it is asleep. Anything else leaves it as it was. */
export function noteRobotActivity(deviceId: string, activity: unknown): void {
  if (activity === "asleep") active.delete(deviceId);
}

/** Turns a parsed demo command into the one line the robot says. No body messages are sent. */
export function runDemoCommand(want: DemoWant, ctx: { deviceId: string; mayTurnOn: boolean }): { say: string; messages: [] } {
  if (want === "off") {
    setDemoMode(ctx.deviceId, false);
    const ruled = getDeviceSettingValue(ctx.deviceId, ROBOT_ADDRESSED_KEY) === true;
    return { say: ruled ? "Okay, I'll only answer when you say my name." : "Okay, but this robot is still set to answer without its name. Turn on Answer only when spoken to in its settings.", messages: [] };
  }
  if (ctx.mayTurnOn) {
    setDemoMode(ctx.deviceId, true);
    return { say: "Okay, I'll keep listening. You don't need to say my name.", messages: [] };
  }
  return { say: "I can't keep listening here. An adult can turn that on for a robot set to adult controls.", messages: [] };
}

export function __resetDemoModeForTests(): void {
  active.clear();
}