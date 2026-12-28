// W3-B2 part B1: the reply alerts switch. One boolean per person; Home's proactive scheduler reads it
// (lib/accounts/proactiveWiring.ts) and checks each active mail account's headers every 15 minutes.
// CALENDAR-CLASH rides along here: the calendar clash switch, read by lib/accounts/calendarClash.ts.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const REPLY_ALERT_SETTINGS_KEYS = [SettingsKey.parse({
  key: "mail.reply_alerts", scope: "person", selector: "boolean", default: false, label: "Reply alerts",
  help: "Tells you when someone answers a message you sent. Home checks new mail every 15 minutes; when a reply arrives, the home's own model reads it to skip ones that need nothing from you. Works with Gmail for now.",
  level: "basic", lives_in: "person.notify_mail", honoured_by: ["home"],
}), SettingsKey.parse({
  key: "mail.muted_senders", scope: "person", selector: "text", default: "", label: "Muted senders",
  help: "No reply alert for mail from these addresses. Separate them with commas or spaces.",
  level: "basic", lives_in: "person.notify_mail", honoured_by: ["home"],
}), SettingsKey.parse({
  key: "mail.muted_threads", scope: "person", selector: "text", default: "", label: "Muted conversations",
  help: "No reply alert for these conversations. Separate message ids with spaces.",
  level: "basic", lives_in: "person.notify_mail", honoured_by: ["home"],
}), SettingsKey.parse({
  key: "mail.reply_delivery", scope: "person", selector: "select", range: { options: ["now", "morning"], option_labels: { now: "As they arrive", morning: "Once, in the morning" } }, default: "now", label: "When to tell you about replies",
  help: "Choose an alert as each reply arrives, or keep them until 8 in the morning.", copy: { does: "Alert as replies arrive, or keep them until 8 in the morning." },
  level: "basic", lives_in: "person.notify_mail", honoured_by: ["home"],
}), SettingsKey.parse({
  key: "calendar.clash_alerts", scope: "person", selector: "boolean", default: false, label: "Calendar clash alerts",
  help: "Tells you when two things on your calendar overlap. Home looks at the next seven days every hour.",
  level: "basic", lives_in: "person.notify_mail", honoured_by: ["home"],
}), SettingsKey.parse({
  key: "calendar.soon_alerts", scope: "person", selector: "boolean", default: false, label: "Starts soon alerts",
  help: "Tells you when something on your calendar starts in the next 15 minutes. A linked phone already alerts you, so this is off unless you want it here too.",
  level: "basic", lives_in: "person.notify_mail", honoured_by: ["home"],
}), SettingsKey.parse({
  key: "lists.tell_checked_off", scope: "person", selector: "boolean", default: false, label: "Checked-off items",
  help: "Tells you when someone else checks something off a household list, at most once an hour for each list.", copy: { does: "Tell me when someone checks off a household list item." },
  level: "basic", lives_in: "person.notify_mail", honoured_by: ["home"],
})];
