// Spoken commands for a robot: "lower your volume", "turn around", "look left", "hold still".
// A line is a command only when it is exactly one clear request once lead-ins, the robot's name and trailing
// politeness come off. Anything longer or about something else goes to the model as before. The addressed gate
// runs first, so this only ever sees lines the robot may answer. The wire messages are additive extensions of
// the existing `{type:"command"}` channel; docs/design/robot-voice-commands-2026-12-15.md lists what the robot does with each.

import { nameVariants } from "@/lib/robotAddressed";

export const ROBOT_COMMAND_IDS = [
  "volume_up",
  "volume_down",
  "volume_set",
  "turn_around",
  "look_at_me",
  "look_left",
  "look_right",
  "look_up",
  "look_down",
  "hold_still",
  "face_front",
  "be_quiet",
  "say_again",
  "be_quiet_for",
  "talk_again",
  "mute",
] as const;
export type RobotCommandId = (typeof ROBOT_COMMAND_IDS)[number];

/** Volume moves in steps of 10 points and never goes under 20 (the robot.volume setting's own floor). */
export const VOLUME_STEP = 10;
export const VOLUME_FLOOR = 20;
export const VOLUME_CEILING = 100;
/** The robot never turns faster than this, in degrees a second. */
export const MAX_TURN_DEG_PER_S = 30;
/** How long hold_still keeps the body still unless told otherwise. */
const HOLD_STILL_SECONDS = 120;

export type ParsedRobotCommand = { id: RobotCommandId; level?: number; minutes?: number; /** Repeat the previous reply without changing volume. */ repeat?: boolean };

export type RobotCommandMessage =
  | { type: "command"; name: "aim"; command_id: "aim"; aim_id: string; yaw_deg?: number; pitch_deg?: number; max_deg_per_s: number; hold_s: number }
  | { type: "command"; name: "volume"; command_id: "volume_up" | "volume_down" | "volume_set"; level: number }
  | { type: "command"; name: "turn"; command_id: "turn_around"; yaw_deg: number; max_deg_per_s: number }
  | {
      type: "command";
      name: "look_direction";
      command_id: "look_left" | "look_right" | "look_up" | "look_down";
      direction: "left" | "right" | "up" | "down";
      yaw_deg: number;
      pitch_deg: number;
      max_deg_per_s: number;
    }
  | { type: "command"; name: "face_front"; command_id: "face_front"; max_deg_per_s: number }
  | { type: "command"; name: "hold_still"; command_id: "hold_still"; seconds: number }
  | { type: "command"; name: "look_at_speaker"; command_id: "look_at_me" };

/** `repeatLast`: the person could not hear, so the robot says its last words again, louder for a volume line and at the same level for "say that again". */
export type RobotCommandOutcome = { say: string; messages: RobotCommandMessage[]; repeatLast?: boolean };

export type RobotCommandContext = {
  /** The robot's current volume setting, 20 to 100. */
  currentVolume(): number;
  /** Writes robot.volume. False when this person may not change it. */
  setVolume(level: number): boolean;
  /** Stores how many minutes the robot stays quiet; 0 ends it. False when this person may not change it. */
  setQuiet?(minutes: number): boolean;
  /** Stores the mute. There is no spoken way back: a muted robot hears nothing. */
  mute?(): boolean;
};

const LEAD_INS = ["can you", "could you", "would you", "will you", "you can", "all right", "alright", "okay", "please", "just", "hey", "ok", "so", "um", "uh", "a little", "a bit", "little", "bit", "much"];
const TAILS = ["for me", "for us", "a little", "a bit", "please", "thanks", "thank you", "now", "then", "again"];

const byLength = (phrases: string[]) => [...phrases].sort((a, b) => b.length - a.length);

function leading(words: string[], phrases: string[]): number {
  for (const phrase of phrases) {
    const parts = phrase.split(" ");
    if (parts.length <= words.length && parts.every((p, i) => words[i] === p)) return parts.length;
  }
  return 0;
}

const VOLUME_NOUN = "(your |the |my )?volume";
const RULES: { id: RobotCommandId; re: RegExp; repeat?: boolean }[] = [
  // About the robot's own voice, said to it: louder and again, or softer. A line about the room ("too quiet in here") is longer and goes to the model.
  { id: "volume_up", repeat: true, re: /^((i )?(cant|can not|cannot|couldnt) hear (you|u)( (well|very well|that|anything))?|(its|it is|youre|you are|thats|that is) (too |a bit |a little |so |really )?(quiet|soft|low|faint|hard to hear)|speak up)$/ },
  { id: "volume_down", re: /^((its|it is|thats|that is|youre|you are) (too |a bit |a little |so |really )?(loud|noisy|shouting|yelling)|youre shouting|you are shouting|quiet down|not so loud)$/ },
  { id: "volume_down", re: new RegExp(`^((lower|reduce|decrease|drop|turn down) ${VOLUME_NOUN}|turn ${VOLUME_NOUN} down|volume down|quieter|softer|turn it down|make it (a bit |a little )?(quieter|softer|lower)|go (a bit |a little )?(quieter|softer|lower)|(turn|bring|take) ${VOLUME_NOUN.replace("volume","(volume|sound)")} down|make ${VOLUME_NOUN} (lower|quieter|softer)|(be|get|speak|talk|sound) (more )?(quieter|softer|quietly|softly))$`) },
  { id: "volume_up", re: new RegExp(`^((raise|increase|boost|turn up) ${VOLUME_NOUN}|turn ${VOLUME_NOUN} up|volume up|louder|turn it up|make it (a bit |a little )?(louder|higher)|go (a bit |a little )?(louder|higher)|(turn|bring|take) ${VOLUME_NOUN.replace("volume","(volume|sound)")} up|make ${VOLUME_NOUN} (higher|louder)|(be|get|speak|talk|sound) (more )?(louder|loudly))$`) },
  { id: "say_again", repeat: true, re: /^(what did you say|what did you just say|what were you saying|say that( again)?|repeat that)$/ },
  { id: "turn_around", re: /^(turn|spin) (yourself )?around$/ },
  { id: "look_at_me", re: /^(look at (me|us)|look (over )?here|look this way|over here|face (me|us)|turn (to|toward|towards) (me|us)|turn this way)$/ },
  { id: "look_left", re: /^(look|turn) (to )?(the |your )?left$/ },
  { id: "look_right", re: /^(look|turn) (to )?(the |your )?right$/ },
  { id: "look_up", re: /^look up$/ },
  { id: "look_down", re: /^look down$/ },
  { id: "face_front", re: /^(face (the )?front|(look|face) (forward|straight|ahead|straight ahead)|come back|back to front)$/ },
  { id: "hold_still", re: /^(stop moving|hold still|stay still|be still|freeze|dont move|do not move|stay put)$/ },
  { id: "mute", re: /^(mute( yourself)?|turn off your (mic|microphone|ears)|privacy mode( on)?)$/ },
  { id: "be_quiet", re: /^(be quiet|stop talking|stop speaking|quiet|hush|shush|silence)$/ },
];
const SET_RE = new RegExp(`^(set )?${VOLUME_NOUN} (to |at )?(\\d{1,3})( percent)?$`);

const UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90 };
const QUIET_FOR_RE = /^(?:be quiet|stop talking|quiet|hush|shush|dont talk|do not talk) for (.+)$/;

/** "20 minutes", "twenty five minutes", "half an hour", "two hours" as minutes, at most a day. Null when it is not a length of time. */
function spokenMinutes(text: string): number | null {
  if (text === "half an hour") return 30;
  const match = /^(.+?) (minutes?|mins?|hours?)$/.exec(text);
  if (!match) return null;
  const parts = match[1]!.split(" ");
  const value = (word: string) => (/^\d+$/.test(word) ? Number(word) : word === "a" || word === "an" ? 1 : TENS[word] ?? (UNITS.indexOf(word) + 1 || Number.NaN));
  const count = parts.length === 1 ? value(parts[0]!) : parts.length === 2 && TENS[parts[0]!] ? TENS[parts[0]!]! + value(parts[1]!) : Number.NaN;
  const minutes = count * (match[2]!.startsWith("h") ? 60 : 1);
  return Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 24 * 60) : null;
}

/** The one command a remark is, or null. Pure; never touches the robot. */
export function parseRobotCommand(text: string, names: string[] = ["reachy"]): ParsedRobotCommand | null {
  const called = nameVariants(names.length > 0 ? names : ["reachy"], text);
  const leads = byLength([...LEAD_INS, ...called]);
  const tails = byLength([...TAILS, ...called].map((p) => p.split(" ").reverse().join(" ")));
  let words = text
    .toLowerCase()
    .replace(/'/g, "")
    .replace(/%/g, " percent")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
  if (words.length === 0 || words.length > 12) return null;
  // Read before the trimming below, which takes "again" and "you can" off a line.
  const whole = words.filter((w) => !called.includes(w) && !["okay", "ok", "hey", "please", "alright", "now"].includes(w)).join(" ");
  if (/^((you (can|may) )?(talk|speak) again|you (can|may) (talk|speak))$/.test(whole)) return { id: "talk_again" };
  for (;;) {
    const head = leading(words, leads);
    if (head > 0) words = words.slice(head);
    const tail = leading([...words].reverse(), tails);
    if (tail > 0) words = words.slice(0, words.length - tail);
    if (head === 0 && tail === 0) break;
  }
  const core = words.join(" ");
  if (!core) return null;
  const quietFor = QUIET_FOR_RE.exec(core);
  const minutes = quietFor ? spokenMinutes(quietFor[1]!) : null;
  if (minutes !== null) return { id: "be_quiet_for", minutes };
  const set = SET_RE.exec(core);
  if (set) {
    const level = Number(set[4]);
    return level >= 0 && level <= 100 ? { id: "volume_set", level } : null;
  }
  for (const rule of RULES) if (rule.re.test(core)) return rule.repeat ? { id: rule.id, repeat: true } : { id: rule.id };
  return null;
}

const clampVolume = (n: number) => Math.min(VOLUME_CEILING, Math.max(VOLUME_FLOOR, n));

const LOOKS = {
  look_left: { direction: "left", yaw_deg: 45, pitch_deg: 0, say: "Okay, looking left." },
  look_right: { direction: "right", yaw_deg: -45, pitch_deg: 0, say: "Okay, looking right." },
  look_up: { direction: "up", yaw_deg: 0, pitch_deg: -20, say: "Okay, looking up." },
  look_down: { direction: "down", yaw_deg: 0, pitch_deg: 20, say: "Okay, looking down." },
} as const;

/** Turns a parsed command into the one line the robot says and the messages its body gets. Volume goes through robot.volume. */
export function runRobotCommand(command: ParsedRobotCommand, ctx: RobotCommandContext): RobotCommandOutcome {
  switch (command.id) {
    case "volume_up":
    case "volume_down":
    case "volume_set": {
      const current = ctx.currentVolume();
      const target =
        command.id === "volume_set"
          ? clampVolume(Math.round((command.level ?? current) / 5) * 5)
          : clampVolume(current + (command.id === "volume_up" ? VOLUME_STEP : -VOLUME_STEP));
      if (target === current) {
        if (command.id === "volume_up") return { say: "That is as loud as I go.", messages: [] };
        if (command.id === "volume_down") return { say: "That is as quiet as I go.", messages: [] };
        return { say: `My volume is already ${current}.`, messages: [] };
      }
      if (!ctx.setVolume(target)) return { say: "I can't change my volume for you.", messages: [] };
      const say = command.id === "volume_up" ? "Okay, louder." : command.id === "volume_down" ? "Okay, quieter." : `Okay, volume ${target}.`;
      return { say, messages: [{ type: "command", name: "volume", command_id: command.id, level: target }], ...(command.repeat ? { repeatLast: true } : {}) };
    }
    case "turn_around":
      return { say: "Okay, turning around.", messages: [{ type: "command", name: "turn", command_id: "turn_around", yaw_deg: 180, max_deg_per_s: MAX_TURN_DEG_PER_S }] };
    case "look_left":
    case "look_right":
    case "look_up":
    case "look_down": {
      const look = LOOKS[command.id];
      return {
        say: look.say,
        messages: [{ type: "command", name: "look_direction", command_id: command.id, direction: look.direction, yaw_deg: look.yaw_deg, pitch_deg: look.pitch_deg, max_deg_per_s: MAX_TURN_DEG_PER_S }],
      };
    }
    case "look_at_me":
      return { say: "Okay, here I am.", messages: [{ type: "command", name: "look_at_speaker", command_id: "look_at_me" }] };
    case "face_front":
      return { say: "Okay, facing front.", messages: [{ type: "command", name: "face_front", command_id: "face_front", max_deg_per_s: MAX_TURN_DEG_PER_S }] };
    case "hold_still":
      return { say: "Okay, holding still.", messages: [{ type: "command", name: "hold_still", command_id: "hold_still", seconds: HOLD_STILL_SECONDS }] };
    case "be_quiet":
      return { say: "Okay.", messages: [] };
    case "be_quiet_for": {
      const minutes = command.minutes ?? 0;
      if (!ctx.setQuiet?.(minutes)) return { say: "I can't stay quiet on a timer for you. Ask an adult to change it in this robot's settings.", messages: [] };
      const length = minutes % 60 === 0 ? (minutes === 60 ? "an hour" : `${minutes / 60} hours`) : `${minutes} minutes`;
      return { say: `Okay, I'll be quiet for ${length}.`, messages: [] };
    }
    case "talk_again":
      if (!ctx.setQuiet?.(0)) return { say: "I can't change that for you. Ask an adult to change it in this robot's settings.", messages: [] };
      return { say: "Okay, I'm back.", messages: [] };
    case "mute":
      if (!ctx.mute?.()) return { say: "I can't mute for you. Ask an adult to turn on Muted in this robot's settings.", messages: [] };
      return { say: "Okay, muted. Turn my microphone back on in my settings.", messages: [] };
    case "say_again":
      return { say: "Okay.", messages: [], repeatLast: true };
  }
}
