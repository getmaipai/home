import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// AV4: off until the blind bench for the written voice has been run and judged (RULES.md rule 14's Code exception).
export const CODING_VOICE_SETTINGS_KEYS = [SettingsKey.parse({
  key: "coding.companion_tone", scope: "household", selector: "boolean", default: false, label: "Companion tone in coding replies",
  help: "Lets the coding helper use each person's companion name and tone in its written replies. It does not change what the helper does or asks first. Off by default.",
  level: "advanced", lives_in: "household.coding_access", honoured_by: ["home"],
})];
