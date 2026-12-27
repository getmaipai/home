import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

/** ROBOT-TRACE-01: one switch for the whole house. Off by default and read per turn, so turning it on or off needs no restart. */
export const TURN_TRACE_KEY = "diagnostics.turn_trace";
export const DIAGNOSTIC_SETTINGS_KEYS = [
  SettingsKey.parse({ key: TURN_TRACE_KEY, scope: "household", selector: "boolean", default: false, label: "Record robot turns for troubleshooting", help: "Keeps a short timeline of each robot turn: when it was heard, what Home decided and what the robot did. For adults it also keeps the words heard and said back, in a file on the hub computer. It is deleted after a day, and at once when you turn this off.", level: "advanced", lives_in: "household.ai_advanced_chat", honoured_by: ["home"] }),
];
