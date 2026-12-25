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
  // PERCEPT-37 (rules I15 and I16): care sensing over sensors Home Assistant already reports. One household switch, off until an admin turns it
  // on; no consent step is asked. The entity lists are comma-separated ids from this home's own install, so an admin types them.
  SettingsKey.parse({
    key: "care.enabled",
    scope: "household",
    selector: "boolean",
    default: false,
    label: "Care notices from sensors",
    help: "Tells the adults named below when a door was opened at night, a door has been left open or a stove has been on for a long time. Home only tells; it never locks, unlocks or switches anything.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "care.door_sensors",
    scope: "household",
    selector: "text",
    default: "",
    label: "Door sensors to watch",
    help: "Home Assistant door or contact binary sensor entity ids, separated by commas.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "care.stove_sensors",
    scope: "household",
    selector: "text",
    default: "",
    label: "Stove sensors to watch",
    help: "Home Assistant stove or hob binary sensor entity ids, separated by commas.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "care.person_sensors",
    scope: "household",
    selector: "text",
    default: "",
    label: "Person occupancy sensors to watch",
    help: "Frigate person-occupancy binary sensor entity ids in Home Assistant, separated by commas. While the away watch is on, one of them turning on says a person is at home.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "care.posture_cameras",
    scope: "household",
    selector: "text",
    default: "",
    label: "Cameras that watch for a fall",
    help: "Home Assistant camera entity ids, separated by commas. Home looks every few seconds, keeps no picture, and tells the care recipients when someone lies still.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "care.away_watch",
    scope: "household",
    selector: "boolean",
    default: false,
    label: "Tell someone when a person is seen at home",
    help: "While on, a watched person-occupancy sensor turning on sends one notice to the people named below.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "care.recipients",
    scope: "household",
    selector: "text",
    default: "",
    label: "Who gets care notices",
    help: "Person ids, separated by commas. Leave it empty and the owners get them. Only adults are told, whatever is typed here.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  // PERCEPT-29 (rule I12): who was met at home. Off until an admin turns it on, because a voice print of a stranger is a record worth choosing.
  SettingsKey.parse({
    key: "people.learn_at_home",
    scope: "household",
    selector: "boolean",
    default: false,
    label: "Learn the names of people met at home",
    help: "When someone says their name to the robot, Home remembers their voice, encrypted, on this hub. They can say forget me.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  // PM-L2 (rule I22): guesses about what a named adult likes. Off until an admin turns it on.
  SettingsKey.parse({
    key: "people.infer_likes",
    scope: "household",
    selector: "boolean",
    default: false,
    label: "Guess what people like from what the robot sees",
    help: "The robot may keep a guess such as a character a named adult is wearing or watching, encrypted, for 30 days, and ask once a day when they are alone with it. Never for guests or children. They can say forget that.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
  // CL-FOUNDATION (continual-learning design): the fast learning loop. Off until an admin turns it on.
  SettingsKey.parse({
    key: "learning.enabled",
    scope: "household",
    selector: "boolean",
    default: false,
    label: "Keep learning from what the robot hears",
    help: "Home keeps what it hears as guesses with evidence: a language a person speaks, a name they give. A guess is never said as a fact until it has been confirmed. Each person can see and correct their own.",
    level: "advanced",
    lives_in: "household.integrations",
    honoured_by: ["home"],
  }),
];
