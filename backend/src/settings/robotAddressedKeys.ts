import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

/** Talk timing, step 1: one switch per robot. Off by default. When on, the robot's voice path answers a line only on positive
 *  evidence that it was meant for the robot (lib/robotAddressed.ts): its name used as address, or a follow-up right after it spoke. */
export const ROBOT_ADDRESSED_KEY = "robot.answer_when_addressed";
export const ROBOT_ADDRESSED_SETTINGS_KEYS = [
  SettingsKey.parse({ key: ROBOT_ADDRESSED_KEY, scope: "device", selector: "boolean", default: false, label: "Answer only when spoken to", help: "The robot replies only when someone says its name, or keeps talking to it right after it answered. A television, a video and people talking to each other get no reply.", level: "advanced", lives_in: "robot.hello", honoured_by: ["home"] }),
];
