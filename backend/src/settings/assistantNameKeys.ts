import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// ASSIST-NAME-01: its own file, so the registry does not pull in the persona module (an import cycle).
export const ASSISTANT_NAME_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: "persona.assistant_name", scope: "person", selector: "text", default: "", label: "Assistant name",
    help: "What you call your assistant. It shows in chat, on your Home page and on your alerts. Leave it empty to use the companion's own name.",
    copy: { does: "The name shown in chat, on Home and on your alerts. Empty uses the companion's own name." },
    level: "basic", lives_in: "person.persona", honoured_by: ["home"],
  }),
];
