import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
export const PLAIN_RULES_KEY = "approvals.plain_rules";
export const PLAIN_RULES_SETTINGS_KEYS = [SettingsKey.parse({ key: PLAIN_RULES_KEY, scope: "person", selector: "text", default: "", label: "Written approval rules", help: "Plain word rules can add an ask or block, and never remove a required check.", level: "basic", lives_in: "person.integrations", honoured_by: ["home"] })];
