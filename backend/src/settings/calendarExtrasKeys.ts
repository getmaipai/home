import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const CALENDAR_EXTRAS_SETTINGS_KEYS = [SettingsKey.parse({
  key: "calendar.holidays", scope: "person", selector: "text", default: "",
  label: "Holiday calendars", help: "Optional holiday calendars for your country. Enter JSON such as {\"country\":\"US\",\"subdivision\":\"CA\",\"kinds\":[\"public\",\"bank\"]}. Leave empty to keep them off. Dates are calculated on this device; trading-market holidays are not included.",
  level: "basic", lives_in: "person.calendar", honoured_by: ["home"],
})];
