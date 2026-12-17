// PERCEPT-36: what the robot is for, chosen per robot in Settings, Devices. Device scope like robot.vision, so the
// existing settings routes, the admin gate and the settings_changed push to the robot carry it. The scenarios live in
// lib/perception/scenarios.ts; only "buddy" is offered today because its rules are the ones that are built. It rides
// in Home's registry until a commons spec tag carries it, the same way robot.vision does.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const ROBOT_SCENARIO_KEY = "robot.scenario";

export const ROBOT_SCENARIO_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: ROBOT_SCENARIO_KEY,
    scope: "device",
    selector: "select",
    range: { options: ["buddy"] },
    default: "buddy",
    label: "What the robot is for",
    help: "What this robot spends its time doing. Hang out means it stays near you, follows people and pets around the room and looks at what happens. It sends nobody anything when you are not there, and it is not a smoke alarm, a fall detector or a baby safety device.",
    copy: {
      does: "Chooses the job this robot takes on.",
      option_labels: {
        buddy: "Hang out, be a buddy",
      },
    },
    level: "basic",
    lives_in: "robot.hello",
    honoured_by: ["home"],
  }),
];