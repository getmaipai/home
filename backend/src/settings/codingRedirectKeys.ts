import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// Rule 12 step 11: while on, old Code links (/apps/code, /apps/code/<session>) open the chat that holds the session and the Code entry leaves the rail,
// the phone bar and All apps. The Code screens stay; off keeps today's behavior. On by default; owners and admins write it (household scope).
export const CODING_LEGACY_REDIRECT_KEY = "coding.legacy_redirect";

export const CODING_REDIRECT_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_LEGACY_REDIRECT_KEY, scope: "household", selector: "boolean", default: true, label: "Open coding work in chat",
  help: "Code links go to the chat that holds the session, and Code leaves the sidebar. Your sessions are in the chat list's Code filter.",
  level: "advanced", lives_in: "household.coding", honoured_by: ["home"],
})];
