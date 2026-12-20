import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const MORNING_NOTE_SETTINGS_KEYS = [
  SettingsKey.parse({ key: "brief.morning.enabled", scope: "person", selector: "boolean", default: false, label: "Morning note", help: "A short note about your mail and calendar, once a day. It turns on by itself as soon as you link one of your own mail or calendar accounts. It can only read, and it waits until your household's AI model supports working on its own.", level: "basic", lives_in: "person.notifications", honoured_by: ["home"] }),
  SettingsKey.parse({ key: "brief.morning.time", scope: "person", selector: "text", default: "07:00", label: "Morning note time", help: "When the note is written, as a 24-hour time such as 07:00.", level: "basic", lives_in: "person.notifications", honoured_by: ["home"] }),
];
