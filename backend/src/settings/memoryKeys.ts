import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const MEMORY_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({ key: "memory.learn_from_chats", scope: "person", selector: "boolean", default: true, label: "Learn from chats", help: "Lets Home save useful things you tell it in chat. You can turn this off at any time.", level: "basic", lives_in: "person.memory", honoured_by: ["home"] }),
  SettingsKey.parse({ key: "chat.talk_preferences", scope: "person", selector: "text", default: "", range: { max: 600 }, label: "How I like to be talked to", help: "Tell every companion how you like to be talked to. Only you see this.", level: "basic", lives_in: "person.memory", honoured_by: ["home"] }),
];
