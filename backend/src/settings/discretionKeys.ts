import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const DISCRETION_ENABLED_KEY = "discretion.enabled";
export const DISCRETION_SETTINGS_KEYS = [
  SettingsKey.parse({ key: DISCRETION_ENABLED_KEY, scope: "household", selector: "boolean", default: false, label: "Hold back private things", help: "The companion keeps private matters out of everything it says, and shows each person their own held items when they are signed in.", level: "advanced", lives_in: "household.discretion", honoured_by: ["home"] }),
];
