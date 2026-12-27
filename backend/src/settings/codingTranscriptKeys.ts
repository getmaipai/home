import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// The transcript move (rule 12 steps 9 and 11): while on, a hub job copies each coding session's messages into its chat. On by default in the registry (no admin write needed; the 2026-12-23 memory growth was the Kiwix reference download, not this job, and the job now skips a tick above 3 GB);
// the old messages are kept read-only. Switching it off stops the copy and leaves what was already copied.
export const CODING_TRANSCRIPT_SHADOW_KEY = "coding.transcript_shadow";

export const CODING_TRANSCRIPT_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_TRANSCRIPT_SHADOW_KEY, scope: "household", selector: "boolean", default: true, label: "Copy coding messages into chats",
  help: "Copies each coding session's messages into its chat. The old messages are kept read-only, so nothing is lost.",
  level: "advanced", lives_in: "household.coding_experiments", honoured_by: ["home"],
})];

// CODE-08 step 5a: one reader of a session's messages (GET /api/code/sessions/:id/messages) may read them from the chat copy of the messages.
// Off by default. The copy is used only for the owner at adult band, only while it matches the old messages exactly; any doubt falls back to the old reader.
export const CODING_READ_FROM_PARTS_KEY = "coding.read_from_parts";

export const CODING_READ_FROM_PARTS_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_READ_FROM_PARTS_KEY, scope: "household", selector: "boolean", default: false, label: "Read coding messages from the chat copy",
  help: "Serves a coding session's message list from its chat copy only while the copy matches the original exactly, and an owner or admin can change it.",
  level: "advanced", lives_in: "household.coding_experiments", honoured_by: ["home"],
})];

// Rule 12 step 10: deleting a chat that holds a coding workspace takes the workspace to the 30 day trash with it, and the other way round. On by default; off keeps the older behavior.
export const CODING_DELETION_FOLLOWS_KEY = "coding.deletion_follows_conversation";

export const CODING_DELETION_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_DELETION_FOLLOWS_KEY, scope: "household", selector: "boolean", default: true, label: "Deleting a chat also deletes its coding workspace",
  help: "When you delete a chat that holds a coding workspace, the workspace goes to the trash with it. Deleting the workspace hides its chat. Both come back together.",
  level: "advanced", lives_in: "household.coding_access", honoured_by: ["home"],
})];

// CODE-08 step C: the write order. Off (the default) a coding message is written to the old table first and copied after, best effort. On, the copy and the old
// table are written in one transaction, copy first: both rows or neither. Only an owner or admin can change it; a failed read of it counts as off.
export const CODING_PARTS_FIRST_KEY = "coding.write_parts_first";

export const CODING_PARTS_FIRST_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_PARTS_FIRST_KEY, scope: "household", selector: "boolean", default: false, label: "Save coding messages to the chat copy first",
  help: "Saves each coding message to its chat copy and the original together, so both always match. Off keeps the older order. An owner or admin can change it.",
  level: "advanced", lives_in: "household.coding_experiments", honoured_by: ["home"],
})];

// CODE-08 step D: the turn engine's own read of a session's transcript (the text that becomes the model's context, the resume and compact checks, the changes dedupe).
// Off (the default) it reads coding_messages exactly as before. On, it reads the chat copy only while coding.read_from_parts AND coding.write_parts_first are also on, and
// only while the whole-session compare is EQUAL right now; any doubt reads coding_messages, so the model is told the same bytes. Only an owner or admin can change it.
export const CODING_READ_PARTS_INTERNAL_KEY = "coding.read_parts_internal";

export const CODING_READ_PARTS_INTERNAL_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_READ_PARTS_INTERNAL_KEY, scope: "household", selector: "boolean", default: false, label: "Build coding context from the chat copy",
  help: "Lets a coding turn read the saved conversation the model sees from the chat copy, only while the copy matches the original exactly and the two copy settings are on; it falls back to the original by itself, you can turn it off any time, the hub log lists each fallback, and an owner or admin can change it.",
  level: "advanced", lives_in: "household.coding_experiments", honoured_by: ["home"],
})];
