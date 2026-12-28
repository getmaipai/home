import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const CALENDAR_EXTRAS_SETTINGS_KEYS = [SettingsKey.parse({
  key: "calendar.holidays", scope: "person", selector: "text", default: "",
  label: "Holiday calendars", help: "Optional holiday calendars for your country. Enter JSON such as {\"country\":\"US\",\"subdivision\":\"CA\",\"kinds\":[\"public\",\"bank\"]}. Leave empty to keep them off. Dates are calculated on this device; trading-market holidays are not included.",
  // Raw JSON until it gets a picker, so it sits under Advanced, not beside the sharing switch.
  level: "advanced", lives_in: "person.calendar", honoured_by: ["home"],
}), SettingsKey.parse({
  // FAMILY-CAL-01: a consent. Plain boolean on purpose: no household or band layer and no self-service admin lock,
  // so nothing but the person's own write turns it on (lib/settings.ts).
  key: "calendar.share_free_busy", scope: "person", selector: "boolean", default: false,
  label: "Share when I'm busy with family", help: "Family members see only when you are busy or free, never event names. With a Google or Outlook account, only your main calendar counts.",
  level: "basic", lives_in: "person.calendar", honoured_by: ["home"],
})];
