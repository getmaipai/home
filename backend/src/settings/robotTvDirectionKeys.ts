import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const ROBOT_TV_DIRECTIONS_KEY = "robot.tv.ignored_directions";
export const ROBOT_TV_LEARNING_KEY = "robot.tv.learn_directions";
export type RobotTvDirections = { directions: number[]; tolerance_rad: number };

export const ROBOT_TV_DIRECTION_SETTINGS_KEYS = [SettingsKey.parse({
  key: ROBOT_TV_DIRECTIONS_KEY,
  scope: "device",
  selector: "text",
  
  default: { directions: [], tolerance_rad: 0.2 },
  label: "Ignored TV directions",
  help: "Directions around the robot that are treated as television audio.",
  level: "advanced",
  lives_in: "robot.hello",
  honoured_by: ["home", "bot"],
}), SettingsKey.parse({
  key: ROBOT_TV_LEARNING_KEY, scope: "household", selector: "boolean", default: true,
  label: "Learn TV directions",
  help: "Learns steady background speech over several minutes. Forgets after quiet, movement or signs of a person. Keeps no audio or words.",
  level: "advanced", lives_in: "household.ai_advanced", honoured_by: ["home"],
})];
