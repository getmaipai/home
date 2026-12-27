import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const UNATTENDED_SETTINGS_KEYS = ([
  ["unattended.model_calls", 60, "Model calls"],
  ["unattended.minutes", 60, "Minutes"],
  ["unattended.pages", 100, "Pages"],
] as const).map(([key, fallback, label]) => SettingsKey.parse({
  key, scope: "household", selector: "number", range: { min: 0 }, default: fallback,
  label: `Background work ${label.toLowerCase()} per person per day`,
  help: `Maximum ${label.toLowerCase()} for background work per person per household day. 0 means no limit.`,
  level: "advanced", lives_in: "household.system_advanced", honoured_by: ["home"], control: { child: "guardian", teen: "guardian", adult: "guardian" },
}));
