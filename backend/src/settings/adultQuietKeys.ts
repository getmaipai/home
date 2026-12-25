// HOME-05, an adult's own quiet hours. The window itself is the existing `person.quiet_hours.from` / `.to` pair (pinned spec; lib/notifications.ts
// quietHours holds what the companion starts on its own and releases it when the window ends). These two keys sit beside them and only an adult's
// own choices read them: an on/off switch (a way out of the household hours) and the days the window starts. They are declared ahead of the
// pinned spec (scripts/settings-ahead-of-spec.json). A teen's and a child's hours are never loosened by them (lib/notifications.ts reads them for the adult band only).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { DAY_LABELS, WEEKDAYS } from "@/settings/childRestKeys";

export const QUIET_HOURS_ENABLED_KEY = "person.quiet_hours.enabled";
export const QUIET_HOURS_DAYS_KEY = "person.quiet_hours.days";

export const isAdultQuietKey = (key: string): boolean => key === QUIET_HOURS_ENABLED_KEY || key === QUIET_HOURS_DAYS_KEY;

/** A minor's own window, `person.quiet_hours.from` / `.to` (pinned spec keys), is a guardian's to set; an adult sets their own. The spec declares no `control` for them, so the registry and settings.ts read it here. */
export const isQuietWindowKey = (key: string): boolean => key === "person.quiet_hours.from" || key === "person.quiet_hours.to";
export const QUIET_WINDOW_CONTROL = { child: "guardian", teen: "guardian", adult: "self" } as const;

const control = { child: "guardian", teen: "guardian", adult: "self" } as const;
const base = { scope: "person", level: "basic", lives_in: "person.notifications", honoured_by: ["home"], control } as const;

export const ADULT_QUIET_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    ...base, key: QUIET_HOURS_ENABLED_KEY, selector: "boolean", default: true, label: "Quiet hours for me",
    help: "While quiet hours run, reply alerts, your morning note and other notices wait and arrive when they end. Alarms and safety alerts always come through. Turn this off to get notices at any hour.",
    copy: { does: "Holds notices for you during your quiet hours. Alarms and safety alerts are never held." },
  }),
  SettingsKey.parse({
    ...base, key: QUIET_HOURS_DAYS_KEY, selector: "select", range: { options: [...WEEKDAYS], multiple: true }, default: [...WEEKDAYS],
    label: "Personal quiet hours on",
    help: "The days your own quiet hours start. A window that runs past midnight belongs to the day it started on. The household's hours are not affected.",
    copy: { does: "Which days your own quiet hours start.", option_labels: DAY_LABELS },
  }),
];
