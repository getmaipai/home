import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

// Rule 12 step 11, CODE-08 step 7 (C21): what an old Code link does. One key, three values:
//   redirect   (default) old Code links (/apps/code, /apps/code/<session>) open the chat that holds the session and the Code entry leaves the rail, the phone bar and All apps;
//   moved_page one plain page says Code now lives in chat, with one link to the Code filter (no session lookup, no title);
//   off        the old Code screens, exactly as before the redirect existed.
// The key first stored a boolean: true reads as redirect and false as off. Anything else reads as redirect (fail closed: no old Code screen opens by accident).
// Owners and admins write it (household scope).
export const CODING_LEGACY_REDIRECT_KEY = "coding.legacy_redirect";

export type CodeRedirectMode = "redirect" | "moved_page" | "off";
export const CODE_REDIRECT_MODES: readonly CodeRedirectMode[] = ["redirect", "moved_page", "off"];

/** The value a stored or received setting means. Booleans from the older key map to their mode; an unknown value is `redirect`. */
export function normalizeCodeRedirect(value: unknown): CodeRedirectMode {
  if (value === false) return "off";
  if (typeof value === "string" && (CODE_REDIRECT_MODES as readonly string[]).includes(value)) return value as CodeRedirectMode;
  return "redirect";
}

export const CODING_REDIRECT_SETTINGS_KEYS = [SettingsKey.parse({
  key: CODING_LEGACY_REDIRECT_KEY, scope: "household", selector: "select", range: { options: [...CODE_REDIRECT_MODES] }, default: "redirect",
  copy: { does: "Picks what an old Code link does: open its chat, show a page that says Code moved, or open the old Code screens.", option_labels: { redirect: "Open the chat", moved_page: "Show a page that says it moved", off: "Open the old Code screens" } },
  label: "Old Code links",
  help: "Code now lives in chat, and your sessions are in the chat list's Code filter. This picks what an old Code link or bookmark does.",
  level: "advanced", lives_in: "household.coding", honoured_by: ["home"],
})];
