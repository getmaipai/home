import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const MEMORY_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({ key: "memory.learn_from_chats", scope: "person", selector: "boolean", default: true, label: "Learn from chats", help: "Lets Home save useful things you tell it in chat. You can turn this off at any time.", level: "basic", lives_in: "person.memory", honoured_by: ["home"] }),
];
