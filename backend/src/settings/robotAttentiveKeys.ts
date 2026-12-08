// ATTENTIVE-01: listening without a wake word. The robot sends what it senses (who is facing it, how far, whether people or a TV are
// talking); lib/attentiveListening.ts decides whether it may answer. Quiet hours, the follow-up window and a person's "may address me"
// switch are the keys that already exist (household.quiet_hours.*, robot.follow_up.seconds, person.robot.may_address); nothing is repeated here.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const ATTENTIVE_ENABLED_KEY = "robot.attentive.enabled";
export const ATTENTIVE_WHO_KEY = "robot.attentive.who_counts";
export const ATTENTIVE_COOLDOWN_KEY = "robot.attentive.cooldown_seconds";

export const ROBOT_ATTENTIVE_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: ATTENTIVE_ENABLED_KEY,
    scope: "device",
    selector: "boolean",
    default: false,
    label: "Listen without a wake word",
    help: "This robot answers when you look at it and talk to it, with no wake word. It stays quiet when people talk to each other, when a TV or music is playing, and during quiet hours.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
  SettingsKey.parse({
    key: ATTENTIVE_WHO_KEY,
    scope: "device",
    selector: "select",
    range: { options: ["facing_me", "facing_or_close", "anyone_near"] },
    default: "facing_me",
    label: "When it decides you are talking to it",
    help: "How sure the robot must be before it answers without a wake word. Children always need to be facing it.",
    copy: {
      does: "Chooses how strict the robot is about being the one you are talking to.",
      options: {
        facing_me: "Only when you are looking at it and within about two and a half meters. The quietest choice.",
        facing_or_close: "When you are looking at it, or when someone it knows is right next to it.",
        anyone_near: "Whenever someone is in front of it and talking. It will answer more, including by mistake.",
      },
      option_labels: {
        facing_me: "Only when you look at it (default)",
        facing_or_close: "When you look at it or stand close",
        anyone_near: "Anyone nearby",
      },
    },
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
  SettingsKey.parse({
    key: ATTENTIVE_COOLDOWN_KEY,
    scope: "device",
    selector: "number",
    range: { min: 0, max: 120, step: 5 },
    default: 20,
    label: "Pause after it talks",
    help: "Seconds the robot stays quiet after it speaks, so it does not jump in again by itself. Your reply right after it talks is still heard, for as long as the follow-up time allows.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
];
