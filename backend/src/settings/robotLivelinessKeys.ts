// How much a resting robot moves on its own. The levels are the shared idle layer's (bot-host expression/idle).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const ROBOT_LIVELINESS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: "robot.liveliness",
    scope: "device",
    selector: "select",
    range: { options: ["still", "calm", "lively"] },
    default: "calm",
    label: "How much the robot moves",
    help: "How much the robot moves on its own while nothing is happening. Still: no glances or swaying. Calm: small, slow moves now and then. Lively: wider moves, twice as often.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
];
