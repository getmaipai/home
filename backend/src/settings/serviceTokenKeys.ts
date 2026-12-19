import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const SERVICE_TOKEN_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({ key: "services.paperless.token", scope: "household", selector: "text", default: "", label: "Paperless-ngx API token", help: "Stored encrypted and can't be read back.", level: "advanced", secret: true, lives_in: "household.media_lookups", honoured_by: ["home"] }),
  SettingsKey.parse({ key: "services.mealie.token", scope: "household", selector: "text", default: "", label: "Mealie API token", help: "Stored encrypted and can't be read back.", level: "advanced", secret: true, lives_in: "household.media_lookups", honoured_by: ["home"] }),
];
