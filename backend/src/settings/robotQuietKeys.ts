// What a robot was told about staying quiet or muted. Stored per robot, so a restart of the hub or the robot keeps it; read through lib/robotQuiet.ts.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const ROBOT_QUIET_UNTIL_KEY = "robot.quiet_until";

export const ROBOT_MUTED_KEY = "robot.muted";

export const ROBOT_QUIET_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: ROBOT_QUIET_UNTIL_KEY,
    scope: "device",
    selector: "text",
    default: "",
    label: "Quiet until",
    help: "Set by saying \"be quiet for 20 minutes\". Until then the robot does not speak first. Alarms, timers and safety alerts still sound. Clear it to end the quiet time now.",
    level: "advanced",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
  SettingsKey.parse({
    key: ROBOT_MUTED_KEY,
    scope: "device",
    selector: "boolean",
    default: false,
    label: "Muted",
    help: "A muted robot takes no sound and no pictures, and rests with its head down. Say \"mute yourself\" to turn it on. It can only be turned off here.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
];
