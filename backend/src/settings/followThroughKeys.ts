import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// MEM-09: off until an adult turns it on. lib/memoryFollowThrough.ts is the only reader.
export const FOLLOW_THROUGH_KEY = "memory.follow_through.enabled";
export const FOLLOW_THROUGH_MUTED_KEY = "memory.follow_through.muted";
export const FOLLOW_THROUGH_SETTINGS_KEYS = [
  SettingsKey.parse({ key: FOLLOW_THROUGH_KEY, scope: "person", selector: "boolean", default: false, label: "Gentle follow-up", help: "Once a day at most, your companion can ask how something is going that you said you would do. Adults only. It stays quiet during your quiet hours and on days you already chatted.", level: "basic", lives_in: "person.notifications", honoured_by: ["home"] }),
  SettingsKey.parse({ key: FOLLOW_THROUGH_MUTED_KEY, scope: "person", selector: "text", default: "", label: "Follow-ups you stopped", help: "The things you told your companion to stop asking about. Separate memory ids with spaces; clear it to let them back.", level: "basic", lives_in: "person.notifications", honoured_by: ["home"] }),
];
