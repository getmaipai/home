// HOME-05: quiet hours and study mode for one child or teen. Every key is person-scoped and guardian-held: only an owner or admin
// writes it (settings.ts assertCanSetCodingPersonKey reads `control`), and the person it is about never sees it listed (settings.ts
// isListedFor). The household time zone decides what "now" is (lib/childRest.ts). Unset means off.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const CHILD_REST_GROUP = "person.rest";
export const QUIET_ENABLED_KEY = "person.chat_quiet.enabled";
export const QUIET_FROM_KEY = "person.chat_quiet.from";
export const QUIET_TO_KEY = "person.chat_quiet.to";
export const QUIET_DAYS_KEY = "person.chat_quiet.days";
export const STUDY_ENABLED_KEY = "person.study_mode.enabled";
export const STUDY_FROM_KEY = "person.study_mode.from";
export const STUDY_TO_KEY = "person.study_mode.to";

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const DAY_LABELS: Record<Weekday, string> = { sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday" };

const control = { child: "guardian", teen: "guardian", adult: "guardian" } as const;
const base = { scope: "person", level: "basic", lives_in: CHILD_REST_GROUP, honoured_by: ["home"], control } as const;

export const CHILD_REST_KEYS: readonly string[] = [QUIET_ENABLED_KEY, QUIET_FROM_KEY, QUIET_TO_KEY, QUIET_DAYS_KEY, STUDY_ENABLED_KEY, STUDY_FROM_KEY, STUDY_TO_KEY];
export const isChildRestKey = (key: string): boolean => CHILD_REST_KEYS.includes(key);

export const CHILD_REST_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    ...base, key: QUIET_ENABLED_KEY, selector: "boolean", default: false, label: "Quiet time",
    help: "During quiet time the companion starts no chats and sends no messages on its own, and a typed message gets one short line saying when chat opens again. Safety and emergency help always work.",
    copy: { does: "Turns chat off for this person during the hours below. Safety help is never turned off." },
  }),
  SettingsKey.parse({
    ...base, key: QUIET_FROM_KEY, selector: "time", default: "21:00", label: "Quiet time starts",
    help: "When chat closes for the evening. A window that ends earlier than it starts runs overnight, like 21:00 to 07:00.",
    copy: { does: "The time chat closes." },
  }),
  SettingsKey.parse({
    ...base, key: QUIET_TO_KEY, selector: "time", default: "07:00", label: "Quiet time ends",
    help: "When chat opens again. The household time zone decides what time it is.",
    copy: { does: "The time chat opens again." },
  }),
  SettingsKey.parse({
    ...base, key: QUIET_DAYS_KEY, selector: "select", range: { options: [...WEEKDAYS], multiple: true }, default: [...WEEKDAYS],
    label: "Quiet time on",
    help: "The days quiet time starts. An overnight window that starts on Friday runs until Saturday morning.",
    copy: { does: "Which days quiet time starts.", option_labels: DAY_LABELS },
  }),
  SettingsKey.parse({
    ...base, key: STUDY_ENABLED_KEY, selector: "boolean", default: false, label: "Study mode",
    help: "While study mode is on, the companion offers only lookup, math, translation, reading and reminder tools. Pictures, music, video, games and the rest are left out.",
    copy: { does: "Limits the companion to learning tools while it is on." },
  }),
  SettingsKey.parse({
    ...base, key: STUDY_FROM_KEY, selector: "time", default: null, label: "Study mode starts",
    help: "Leave both times empty to keep study mode on all day while the switch is on.",
    copy: { does: "The time study mode starts each day." },
  }),
  SettingsKey.parse({
    ...base, key: STUDY_TO_KEY, selector: "time", default: null, label: "Study mode ends",
    help: "Leave both times empty to keep study mode on all day while the switch is on.",
    copy: { does: "The time study mode ends each day." },
  }),
];
