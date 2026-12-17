// PERCEPT-43 (rule I7): a camera Home Assistant already exposes becomes a source Home may look through. The list lives in one household key
// rather than in rows of its own: one Home Assistant instance serves the whole home, so `home.base_url` and `home.access_token` (see
// homeAssistantKeys.ts) sit beside it under the same integrations heading.
//
// A plain text selector, not a list picker: entity ids come from the household's own Home Assistant install, which this declaration cannot
// reach, so an admin types them. lib/perception/cameraSource.ts splits on commas, trims, drops blanks and keeps the order an admin typed.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const PERCEPTION_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: "perception.cameras",
    scope: "household",
    selector: "text",
    default: "",
    label: "Cameras Home may look through",
    help: "Home Assistant camera entities an admin added, separated by commas. Home takes one picture only when an adult asks, and keeps none.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  // PERCEPT-19 (rules I2 and I4): what Home keeps about the things it is shown. Off until an admin turns it on, because a name and a
  // fingerprint of every object in the house is a record worth choosing.
  SettingsKey.parse({
    key: "perception.thing_memory",
    scope: "household",
    selector: "boolean",
    default: false,
    label: "Remember things at home",
    help: "Home keeps a name and an encrypted fingerprint of things it is shown, never a picture; an admin can see and forget them.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
];
