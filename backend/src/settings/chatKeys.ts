// NAT-07b: the person's own switch for being asked about something they mentioned last time, once, when a chat opens
// ("how did the interview go?"). Declared here until a commons spec tag carries it (spec/settings/keys.json).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const PICK_UP_THREADS_KEY = "chat.pick_up_threads";

export const CHAT_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: PICK_UP_THREADS_KEY,
    scope: "person",
    selector: "boolean",
    default: true,
    label: "Pick up where we left off",
    help: "When a chat opens with a hello, the assistant may ask once about something you mentioned last time, like an event that has now passed. Adults are on by default; teens are off until they turn it on; children never get it. Nothing is asked in a private chat.",
    level: "basic",
    copy: { does: "Lets a new chat ask once how something you mentioned went." },
    lives_in: "person.chat",
    honoured_by: ["home"],
  }),
  // COMPANION-PROMPT-01 (RULES.md rule 14, third exception): off until the reply bench passes; the old prefix is what every spoken, bot and written turn sends while it is off.
  SettingsKey.parse({
    key: "chat.companion_prompt",
    scope: "household",
    selector: "boolean",
    default: false,
    label: "Generated companion prompt",
    help: "Builds each companion's instructions from its name, character and the robot's real body, and sets plain conversation rules (no praise, no tacked-on questions). Off by default while it is tested; turning it on changes how every companion talks.",
    level: "advanced",
    lives_in: "household.chat",
    honoured_by: ["home"],
  }),
  // COMP-07 (RULES.md rule 14, second exception): off until an owner or admin turns it on. The block is wording only and never loosens a gate.
  SettingsKey.parse({
    key: "chat.companion_tone",
    scope: "household",
    selector: "boolean",
    default: false,
    label: "Companion tone in written chat",
    help: "Lets written chat answers use the chosen companion's name and tone. It changes only the wording, never what Home will or will not do, and age and safety rules still come first. Off by default.",
    level: "advanced",
    lives_in: "household.chat",
    honoured_by: ["home"],
  }),
];
