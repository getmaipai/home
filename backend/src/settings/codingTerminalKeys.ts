import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const CODING_TERMINAL_SETTINGS_KEYS = [SettingsKey.parse({
  key: "coding.person.terminal", scope: "person", selector: "boolean", default: false, label: "Terminal",
  help: "Lets this child or teen open a terminal in their coding session and type commands. Adults always can.",
  level: "basic", lives_in: "person.coding", honoured_by: ["home"], control: { child: "guardian", teen: "guardian", adult: "self" },
})];
