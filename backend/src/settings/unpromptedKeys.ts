import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

import { PROACTIVE_PAUSED_KEY, UNPROMPTED_DIAL_KEY } from "@/settings/unpromptedKeyNames";
export { PROACTIVE_PAUSED_KEY, UNPROMPTED_DIAL_KEY };
export const UNPROMPTED_SETTINGS_KEYS = [SettingsKey.parse({
  key: PROACTIVE_PAUSED_KEY, scope: "person", selector: "boolean", default: false, label: "Pause everything",
  help: "Stops scheduled messages, morning notes and other things you did not just ask for. Reminders, alarms, timers and safety messages still arrive. Your other choices are kept.",
  level: "basic", lives_in: "person.chat", honoured_by: ["home"],
}), SettingsKey.parse({
  key: UNPROMPTED_DIAL_KEY, scope: "person", selector: "select",
  range: { options: ["off", "quiet", "normal", "chatty"] }, default: "normal",
  label: "Unprompted messages",
  help: "Choose how often Home sends messages you did not ask for. Safety messages and reminders you asked for always arrive.",
  level: "basic", lives_in: "person.chat", honoured_by: ["home"],
})];
