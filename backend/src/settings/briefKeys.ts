import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const BRIEF_SETTINGS_KEYS = [SettingsKey.parse({
  key: "media.brief.prefs", scope: "person", selector: "text", default: "", label: "Prompt preferences",
  help: "How much the app fills in a short idea for you, and what you chose to keep as a default.",
  level: "expert", lives_in: "person.brief_prefs", honoured_by: ["home"],
})];
