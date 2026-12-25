import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

/** HOME-04: the read-only brief for a teen. A guardian (owner or admin) turns it on; the teen sees the switch and cannot change it.
 * Never for a child, never mail or reply alerts (those stay adult switches). */
export const TEEN_BRIEF_SETTINGS_KEYS = [SettingsKey.parse({
  key: "brief.teen.enabled", scope: "person", selector: "boolean", default: false, label: "Morning brief", level: "basic", lives_in: "person.notifications", honoured_by: ["home"],
  help: "A short read-only note each morning from your own reminders, to-dos, finished and waiting creations, and the weather. It never shows mail or anyone else's things, and it cannot do anything. A guardian turns it on.",
  control: { child: "guardian", teen: "guardian", adult: "self" },
})];
