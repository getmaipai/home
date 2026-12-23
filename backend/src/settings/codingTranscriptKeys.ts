import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// The transcript move (rule 12 steps 9 and 11): while on, a hub job copies each coding session's messages into its chat. Off by default (2026-12-23: the hub job grew the process to many GB on a live hub; turn it on to copy old coding sessions into chats);
// the old messages are kept read-only. Switching it off stops the copy and leaves what was already copied.
export const CODING_TRANSCRIPT_SHADOW_KEY = "coding.transcript_shadow";

export const CODING_TRANSCRIPT_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_TRANSCRIPT_SHADOW_KEY, scope: "household", selector: "boolean", default: false, label: "Copy coding messages into chats",
  help: "Copies each coding session's messages into its chat. The old messages are kept read-only, so nothing is lost.",
  level: "advanced", lives_in: "household.coding", honoured_by: ["home"],
})];

// Rule 12 step 10: deleting a chat that holds a coding workspace takes the workspace to the 30 day trash with it, and the other way round. On by default; off keeps the older behavior.
export const CODING_DELETION_FOLLOWS_KEY = "coding.deletion_follows_conversation";

export const CODING_DELETION_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_DELETION_FOLLOWS_KEY, scope: "household", selector: "boolean", default: true, label: "Deleting a chat also deletes its coding workspace",
  help: "When you delete a chat that holds a coding workspace, the workspace goes to the trash with it. Deleting the workspace hides its chat. Both come back together.",
  level: "advanced", lives_in: "household.coding", honoured_by: ["home"],
})];
