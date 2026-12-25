// The person's own time zone. Alarms, reminders, notifications, the morning note and the follow-through nudge already read this key;
// it was never registered, so no one could set it. Home declares it ahead of the pinned spec tag (scripts/settings-ahead-of-spec.json).
// An empty value means "use the hub's own zone"; any other value must be a zone Home knows (validateSelectorValue).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const TIME_ZONE_SETTINGS_KEYS = [
  SettingsKey.parse({ key: "time.time_zone", scope: "person", selector: "text", default: "", label: "Time zone", help: "Your own time zone, like America/Chicago. Alarms, reminders and notes use it. Leave it empty to use the home's time zone.", level: "basic", lives_in: "person.clock", honoured_by: ["home"] }),
];
