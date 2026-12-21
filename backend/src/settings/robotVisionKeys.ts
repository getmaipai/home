// ROBOT-VISION-01 (owner's ruling, 2026-10-21): the per-robot camera setting an admin chooses in Settings, Devices. Device scope like
// robot.voice.id, so the existing settings routes, the admin gate and the settings_changed push to the robot carry it. It rides in
// Home's registry until a commons spec tag carries it (the same way robot.controls does). The rule is lib/robotVision.ts.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const ROBOT_VISION_KEY = "robot.vision";

export const ROBOT_VISION_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: "robot.hand_gestures",
    scope: "device",
    selector: "boolean",
    default: false,
    label: "Recognize hand gestures",
    help: "Lets this robot send one picture to Home for hand landmarks when needed. Pictures are checked and dropped. Off when the camera or ambient listening is off.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
    secret: false,
  }),
  // PERCEPT-36: what this robot is for. One job is built today.
  SettingsKey.parse({
    key: "robot.job",
    scope: "device",
    selector: "select",
    range: { options: ["buddy"] },
    default: "buddy",
    label: "Robot job",
    help: "What this robot is for. Be a buddy keeps you company and sometimes remarks on what it sees.",
    copy: {
      does: "Chooses what the robot is for.",
      options: { buddy: "The robot keeps you company and now and then says something about what it sees." },
      option_labels: { buddy: "Be a buddy (default)" },
    },
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
    secret: false,
  }),
  SettingsKey.parse({
    key: ROBOT_VISION_KEY,
    scope: "device",
    selector: "select",
    range: { options: ["continual", "on_demand", "none"] },
    default: "continual",
    label: "Robot vision",
    help: "How this robot uses its camera. Always watching keeps a short-lived idea of what is around it. Only when I ask looks when someone asks it to. Camera off never uses the camera. Pictures are never saved.",
    copy: {
      does: "Chooses when the robot looks through its camera.",
      options: {
        continual: "The robot keeps a short, expiring idea of what is around it: who is in view, what it is looking at, whether the room is dark. Pictures are checked and thrown away.",
        on_demand: "The robot looks only when someone asks it to, for example 'what do you see?'.",
        none: "The camera is never used. The robot cannot see anything.",
      },
      option_labels: {
        continual: "Always watching (default)",
        on_demand: "Only when I ask",
        none: "Camera off",
      },
    },
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
  SettingsKey.parse({
    key: "robot.perception.seen_before",
    scope: "device",
    selector: "boolean",
    default: false,
    label: "Remember faces it has seen",
    help: "When on, the robot can tell that it has seen a face before. It does not know who that face is. Faces are kept in memory for up to 30 days and forgotten when the robot restarts.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "robot.perception.attributes",
    scope: "device",
    selector: "boolean",
    default: false,
    label: "Appearance guesses",
    help: "When someone asks, the robot may guess how old an unrecognized person looks and other details of their appearance. A likely child also makes a stranger's turn child safe. Guesses are never saved.",
    level: "advanced",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
  SettingsKey.parse({
    key: "robot.sleep.on_request",
    scope: "device",
    selector: "boolean",
    default: true,
    label: "Go to sleep when asked",
    help: "When on, the robot sleeps after it hears you say good night or go to sleep.",
    level: "basic",
    secret: false,
    lives_in: "robot.hello",
    honoured_by: ["home"],
  }),
];

// ROBOT-LEVELS-01 (owner request, 2026-10-21): the robot's default volume and screen brightness, set per robot in Settings, Devices.
// The bot stores each as the robot's owner level and applies it by day; a change by voice afterwards still updates the stored level, and
// night keeps its own dimmed levels and restores the day level exactly.
export const ROBOT_LEVELS_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: "robot.volume",
    scope: "device",
    selector: "number",
    range: { min: 20, max: 100, step: 5 },
    default: 70,
    label: "Robot volume",
    help: "How loud this robot speaks by default, from 20 to 100 percent. You can also tell it 'volume to 60'. At night it plays quieter and goes back to this level in the morning.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
  SettingsKey.parse({
    key: "robot.brightness",
    scope: "device",
    selector: "number",
    range: { min: 10, max: 100, step: 5 },
    default: 100,
    label: "Robot screen brightness",
    help: "How bright this robot's screen is by default, from 10 to 100 percent. You can also tell it 'brightness to 50'. At night it dims and goes back to this level in the morning.",
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home", "bot"],
  }),
];
