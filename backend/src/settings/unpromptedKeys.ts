import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const UNPROMPTED_DIAL_KEY = "unprompted.dial";
export const UNPROMPTED_SETTINGS_KEYS = [SettingsKey.parse({
  key: UNPROMPTED_DIAL_KEY, scope: "person", selector: "select",
  range: { options: ["off", "quiet", "normal", "chatty"] }, default: "normal",
  label: "Unprompted messages",
  help: "Choose how often Home sends messages you did not ask for. Safety messages and reminders you asked for always arrive.",
  level: "basic", lives_in: "person.chat", honoured_by: ["home"],
})];
