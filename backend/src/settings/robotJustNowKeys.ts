import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

/** HUM-97 stage 1: one switch per robot. Off by default. When on, a robot turn is told what the home's players are playing. */
export const ROBOT_JUST_NOW_KEY = "robot.knows_what_is_playing";
/** HUM-97 stage 2 (rules I1, A1): the robot may send speech while media plays, so its words can be followed for a minute. */
export const ROBOT_FOLLOW_REACTIONS_KEY = "robot.follow_reactions";
export const ROBOT_JUST_NOW_SETTINGS_KEYS = [
  SettingsKey.parse({ key: ROBOT_FOLLOW_REACTIONS_KEY, scope: "device", selector: "boolean", default: false, label: "Follow what you react to", help: "While a television or video plays, the robot sends the speech it hears to your hub, which keeps the words in memory for 60 seconds. It also hears people talking over it. Nothing is saved. Needs Listen for household sounds set to continual.", level: "advanced", lives_in: "robot.hello", honoured_by: ["home", "bot"] }),
  SettingsKey.parse({ key: ROBOT_JUST_NOW_KEY, scope: "device", selector: "boolean", default: false, label: "Know what is playing", help: "The robot is told the title of what your players are playing, so it can follow a reaction like \"that was funny\". When it cannot tell, it asks. Children's turns never get the title.", level: "advanced", lives_in: "robot.hello", honoured_by: ["home"] }),
];
