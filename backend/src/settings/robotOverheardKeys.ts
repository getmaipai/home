// OVERHEARD-01: a robot waiting for its wake word keeps the last seconds of sound in its own memory; when the person who spoke then
// looks at it, that speech starts the turn (docs/design/overheard-then-addressed-2026-12-23.md). On by default (rule D1). Home also
// checks the switch and the window, so a robot that sends a clip with the switch off has it ignored.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const OVERHEARD_ENABLED_KEY = "robot.overheard.enabled";
export const OVERHEARD_WINDOW_KEY = "robot.overheard.window_seconds";
/** The longest clip Home takes, in milliseconds (the robot keeps 12 s; a look picks at most this much). */
export const OVERHEARD_MAX_CLIP_MS = 10_000;
export const OVERHEARD_DEFAULT_WINDOW_S = 4;

export const ROBOT_OVERHEARD_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: OVERHEARD_ENABLED_KEY,
    scope: "device",
    selector: "boolean",
    default: true,
    label: "Answer what you said just before you looked at it",
    help: "While it waits for its wake word, the robot keeps the last few seconds of sound in its own memory, never saved. If you look at it right after you spoke, it takes what you said as your question, or asks if you meant it. Talk that was not for it is dropped without a word.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
  SettingsKey.parse({
    key: OVERHEARD_WINDOW_KEY,
    scope: "device",
    selector: "number",
    range: { min: 1, max: 10, step: 1 },
    default: OVERHEARD_DEFAULT_WINDOW_S,
    label: "How soon after you speak the look counts",
    help: "Seconds between the end of your words and the moment you look at the robot. A longer time makes it answer more things you said a moment ago, and sometimes things that were not for it.",
    level: "advanced",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
];
