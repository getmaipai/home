import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// The transcript shadow period (rule 12 step 9): while on, a hub job copies each coding session's messages into its chat. Off by default.
export const CODING_TRANSCRIPT_SHADOW_KEY = "coding.transcript_shadow";

export const CODING_TRANSCRIPT_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_TRANSCRIPT_SHADOW_KEY, scope: "household", selector: "boolean", default: false, label: "Safety copy of coding messages",
  help: "Copy each coding session's messages into its chat as a safety copy; the old messages stay untouched.",
  level: "advanced", lives_in: "household.coding", honoured_by: ["home"],
})];
