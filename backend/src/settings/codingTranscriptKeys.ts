import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// The transcript shadow period (rule 12 step 9): while on, a hub job copies each coding session's messages into its chat. Off by default.
export const CODING_TRANSCRIPT_SHADOW_KEY = "coding.transcript_shadow";

export const CODING_TRANSCRIPT_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_TRANSCRIPT_SHADOW_KEY, scope: "household", selector: "boolean", default: false, label: "Safety copy of coding messages",
  help: "Copy each coding session's messages into its chat as a safety copy; the old messages stay untouched.",
  level: "advanced", lives_in: "household.coding", honoured_by: ["home"],
})];

// Rule 12 step 10: deleting a chat that holds a coding workspace takes the workspace to the 30 day trash with it, and the other way round. On by default; off keeps the older behavior.
export const CODING_DELETION_FOLLOWS_KEY = "coding.deletion_follows_conversation";

export const CODING_DELETION_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_DELETION_FOLLOWS_KEY, scope: "household", selector: "boolean", default: true, label: "Deleting a chat also deletes its coding workspace",
  help: "When you delete a chat that holds a coding workspace, the workspace goes to the trash with it. Deleting the workspace hides its chat. Both come back together.",
  level: "advanced", lives_in: "household.coding", honoured_by: ["home"],
})];
