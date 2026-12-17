// The reference library's settings (SOURCE-SPEC-01,
// docs/plans/knowledge-sources-2026-09-24.md). Its location is not a setting:
// it is the `reference` data class (DATA-LOCATION-01a).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const REFERENCE_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: "reference.download.when",
    scope: "household",
    selector: "select",
    range: { options: ["anytime", "window"] },
    default: "window",
    label: "Reference download time",
    copy: {
      does: "Downloads reference books anytime or during the nightly window.",
      options: {
        anytime: "Downloads a book as soon as you ask for it, at any hour.",
        window: "Waits for the nightly window so downloads do not slow the home in the day.",
      },
    },
    help: "Choose when reference books may download. The nightly window is set in Home updates.",
    level: "advanced",
    lives_in: "household.reference",
    honoured_by: ["home"],
  }),
  // IMG-SPEC-KEYS (spec-v0.1.80): declared in the spec by the images lane;
  // registered here so the pinned registry matches. Its readers land with
  // ANSWER-IMG; until then nothing reads it.
  SettingsKey.parse({
    key: "reference.images",
    scope: "person",
    selector: "boolean",
    default: true,
    label: "Show pictures in answers",
    help: "Adults and teens are on by default; children are off until a parent enables this. Teens control their own setting.",
    level: "basic",
    lives_in: "person.chat",
    honoured_by: ["home"],
  }),
];
