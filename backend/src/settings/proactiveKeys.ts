// PROACT-06: the per-robot dials for speaking first. The per-person dial (`unprompted.dial`), may-address, quiet hours
// and the hourly cap already exist and are not repeated here. Defaults follow rule D1: on for a shared or adult robot
// (resolved in lib/proactive/inputs.ts), safety only on a minor's or guest's; a stored choice always wins.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const PROACTIVE_SPEAK_KEY = "robot.proactive.speak";
export const PROACTIVE_WAKE_KEY = "robot.proactive.wake_to_speak";

export const PROACTIVE_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: PROACTIVE_SPEAK_KEY, scope: "device", selector: "select",
    range: { options: ["off", "safety_only", "safety_and_timely", "everything"] }, default: "safety_and_timely",
    label: "When it speaks without being asked",
    help: "Choose what this robot may say first. Safety warnings are the only thing a robot on a child's or guest's profile says by default.",
    copy: {
      does: "Chooses which things this robot says out loud before you ask.",
      options: {
        off: "Nothing. It shows messages on your screens instead.",
        safety_only: "Only for safety, such as a tornado warning or an alarm.",
        safety_and_timely: "Safety, things with a deadline, and useful news like a low battery.",
        everything: "Anything useful, including a suggestion it asks about first.",
      },
      option_labels: { off: "Never", safety_only: "Only for safety", safety_and_timely: "Safety and things with a deadline (default)", everything: "Anything useful" },
    },
    level: "basic", lives_in: "robot.hello", honoured_by: ["home", "bot"],
  }),
  SettingsKey.parse({
    key: PROACTIVE_WAKE_KEY, scope: "device", selector: "select",
    range: { options: ["never", "safety_only", "safety_and_timely"] }, default: "safety_and_timely",
    label: "May it wake up to tell you",
    help: "A sleeping robot lifts its head, looks for you, then speaks. It never wakes for small news, and it stays asleep when nobody is there for a deadline.",
    copy: {
      does: "Chooses when a sleeping robot may wake itself to speak.",
      options: {
        never: "It stays asleep and waits until it wakes for another reason.",
        safety_only: "It wakes only for safety, such as a tornado warning.",
        safety_and_timely: "It wakes for safety, and gently for a deadline when someone is nearby.",
      },
      option_labels: { never: "Never", safety_only: "Only for safety", safety_and_timely: "For safety and deadlines (default)" },
    },
    level: "basic", lives_in: "robot.hello", honoured_by: ["home", "bot"],
  }),
];
