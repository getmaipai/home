// COMPANION-PROMPT-01: a short spoken reaction ("Oh no.", "That is wonderful news.") before the robot's full reply, the way a person reacts in
// a third of a second and then answers. Off by default until the numbers on the robot's own path are in (data-scratch/reports/companion-prompt-*).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const QUICK_REACTION_KEY = "robot.quick_reaction";

export const ROBOT_QUICK_REACTION_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: QUICK_REACTION_KEY,
    scope: "device",
    selector: "boolean",
    default: false,
    label: "React out loud before answering",
    help: "The robot says a short reaction, like Oh no or That is wonderful news, a moment after you speak, then gives its answer. A reaction that would only repeat the answer is left out.",
    level: "advanced",
    lives_in: "robot.hello",
    honoured_by: ["home"],
  }),
];
