import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import legacyMap from "@maipai/spec/settings/legacy-sections.json";
import { placeForGroup, settingsPath } from "@/shell/pages/settings/settingsAreas";

const HOME_DEFAULT = "/settings/people-safety";
const PERSONAL_DEFAULT = "/settings/account/profile";
const mappings = legacyMap.mappings;
// STACK-MENU-SYNC-01: places that moved inside Settings (`moved` in legacy-sections.json): the old section or tab and the Stack tab that took it over.
const moved = (legacyMap as { moved?: Array<{ old: { section: string; tab?: string }; new: { section: string; tab?: string } }> }).moved ?? [];

/** Where an old Settings address (`/settings/ai?tab=engines`, `/settings/media?tab=styles`) lives now, or undefined when it did not move. A tab with no row of its own follows its section's row. */
export function movedSettingsTarget(section: string | undefined, tab: string | undefined, key?: string, device?: string): string | undefined {
  if (!section) return undefined;
  // The Clock area is now the Alarms and reminders page under Notifications.
  if (section === "clock" && !tab) return `/settings/notifications/alarms${key ? `#${key}` : ""}`;
  if ((section === "account/profile" || (section === "account" && device === "profile")) && (tab === "pin" || tab === "password")) return `/settings/account/profile/${tab}`;
  if (section === "devices" && device && tab && ["overview", "behaviour", "behavior", "access"].includes(tab)) return `/settings/devices/${encodeURIComponent(device)}/${tab === "behaviour" ? "behavior" : tab}`;
  if (section === "devices" && device === "who-connected") return "/settings/connections/who-connected";
  if (section === "devices" && device === "robot-password") return "/settings/devices/robots";
  const destinations: Record<string, string> = {
    "profile:": "/settings/account/profile", "chat:": "/settings/assistant/chat", "voice:": "/settings/assistant/voice", "data:": "/settings/privacy-memory/memories", "privacy:": "/settings/people-safety/children", "stack:": "/settings/ai-media/models", "media:": "/settings/ai-media/pictures", "apps:": "/settings/devices", "household:": "/settings/people-safety/people", "search:": "/settings/ai-media/search", "backups:": "/settings/system/storage", "advanced:": "/settings/system/network", "ai:": "/settings/ai-media/models", "home-voice:": "/settings/ai-media/voices", "home-voice:voices": "/settings/ai-media/voices", "home-voice:commands": "/settings/ai-media/commands", "appearance:": "/settings/look", "computers:": "/settings/devices/computers", "agent-admin-status:": "/settings/connections/who-connected", "agent-accounts:": "/settings/account/agent-accounts", "agent-usage:": "/settings/account/agent-usage",
    "profile:profile": "/settings/account/profile", "profile:accounts": "/settings/account/connected-accounts", "profile:connected-accounts": "/settings/account/connected-accounts",
    "ai:advanced": "/settings/ai-media/coding", "ai:coding": "/settings/ai-media/coding",
    "chat:general": "/settings/assistant/chat", "chat:personalization": "/settings/assistant/personality", "chat:skills": "/settings/assistant/skills", "chat:shortcuts": "/settings/look/shortcuts", "chat:coding": "/settings/account/coding",
    "voice:voice": "/settings/assistant/voice", "voice:device": "/settings/assistant/this-device", "voice:robot": "/settings/assistant/robot", "voice:listening": "/settings/assistant/music", "voice:playback": "/settings/assistant/music",
    "data:data": "/settings/privacy-memory/memories", "data:advanced": "/settings/privacy-memory/advanced", "data:developer": "/settings/privacy-memory/advanced",
    "privacy:privacy": "/settings/people-safety/children", "privacy:sites": "/settings/people-safety/blocked-sites", "privacy:children": "/settings/people-safety/children",
    "stack:models": "/settings/ai-media/models", "stack:styles": "/settings/ai-media/pictures", "stack:general": "/settings/system/stack-admin", "stack:engines": "/settings/system/stack-admin", "stack:monitor": "/status", "stack:maintain": "/settings/system/stack-admin",
    "media:styles": "/settings/ai-media/pictures", "media:pictures": "/settings/ai-media/pictures", "media:videos": "/settings/ai-media/videos", "media:music": "/settings/ai-media/music", "media:voices": "/settings/ai-media/voices", "media:commands": "/settings/ai-media/commands",
    "apps:robot": "/settings/devices/robots", "apps:integrations": "/settings/connections",
    "household:people": "/settings/people-safety/people", "household:general": "/settings/system", "search:search": "/settings/ai-media/search", "search:books": "/settings/ai-media/books",
    "backups:storage": "/settings/system/storage", "backups:maintenance": "/settings/system/updates", "advanced:network": "/settings/system/network", "advanced:checks": "/settings/system/checks", "advanced:developer": "/settings/system/developer",
  };
  if (section === "apps" && tab === undefined) return device ? `/settings/devices/${encodeURIComponent(device)}?tab=overview` : "/settings/devices";
  if (["profile", "chat", "voice", "data", "privacy", "stack", "media", "apps", "household", "search", "backups", "advanced", "ai", "home-voice", "appearance", "computers", "agent-admin-status", "agent-accounts", "agent-usage"].includes(section)) {
    const target = destinations[`${section}:${tab ?? ""}`] ?? destinations[`${section}:`];
    return target ? `${target}${key ? `#${key}` : ""}` : undefined;
  }
  const row = moved.find((candidate) => candidate.old.section === section && candidate.old.tab === tab && tab !== undefined) ?? moved.find((candidate) => candidate.old.section === section && candidate.old.tab === undefined);
  return row ? settingsPath(row.new.section, row.new.tab, key) : undefined;
}
const LEGACY_GROUPS: Record<string, readonly string[]> = {
  "household.ai": ["household.ai_advanced", "household.ai_models", "household.chat_pause", "household.ai_runtime", "household.ai_developer"],
  "household.network": ["household.network_port"],
};

export function legacySettingsSectionTarget(area: string, section: string, viewer: { canManageHousehold: boolean }, hash = ""): string {
  const mapping = mappings.find((row) => row.old.area === area && row.old.section === section);
  if (!mapping) return area === "home" ? HOME_DEFAULT : area === "chat" ? settingsPath("chat") : PERSONAL_DEFAULT;
  if (mapping.replacement) return settingsPath(mapping.replacement.section, undefined, hash.slice(1));
  const movedTarget = movedSettingsTarget(mapping.new.section, mapping.new.tab, hash.slice(1));
  if (movedTarget) return movedTarget;
  if (mapping.new.section === "household" || ["privacy", "stack", "media", "home-voice", "search", "apps", "backups", "advanced"].includes(mapping.new.section)) {
    if (!viewer.canManageHousehold) return settingsPath(mapping.new.section, mapping.new.tab, hash.slice(1));
  }
  return settingsPath(mapping.new.section, mapping.new.tab, hash.slice(1));
}

export function legacySettingsTarget(search: string, hash: string, viewer: { canManageHousehold: boolean }, registry: readonly SettingsKey[] | undefined): string {
  const params = new URLSearchParams(search);
  const section = params.get("section");
  const oldTab = params.get("tab");
  const key = hash.startsWith("#") ? hash.slice(1) : undefined;
  if (section && !section.includes(".")) {
    if (oldTab === "me" && section === "chat") return settingsPath("chat", undefined, key);
    const oldArea = oldTab === "household" ? "home" : oldTab === "me" ? "account" : oldTab === "device" ? "account" : "chat";
    const target = legacySettingsSectionTarget(oldArea, section, viewer, hash);
    if (oldTab === "device") return `/settings/assistant/this-device${key ? `#${key}` : ""}`;
    return target;
  }
  if (section?.includes(".")) {
    const scope = oldTab === "household" ? "household" : "person";
    const candidates = placeForGroup(section, scope) ? [section] : LEGACY_GROUPS[section] ?? [section];
    for (const group of candidates) {
      const place = placeForGroup(group, scope);
      if (!place) continue;
      const first = key ?? registry?.find((entry) => entry.lives_in === group && entry.scope === scope && entry.level !== "expert")?.key;
      return `/settings/${place.section}${place.page ? `/${place.page}` : ""}${place.tab ? `?tab=${encodeURIComponent(place.tab)}` : ""}${first ? `#${first}` : ""}`;
    }
    return scope === "household" ? HOME_DEFAULT : PERSONAL_DEFAULT;
  }
  if (oldTab === "household") return viewer.canManageHousehold ? HOME_DEFAULT : PERSONAL_DEFAULT;
  if (oldTab === "device") return `/settings/assistant/this-device${key ? `#${key}` : ""}`;
  return PERSONAL_DEFAULT;
}

export function retiredManagePageTarget(pathname: string, viewer: { canManageHousehold: boolean }): string | undefined {
  const path = pathname.replace(/\/$/, "");
  if (path === "/voices") return viewer.canManageHousehold ? "/settings/ai-media/voices" : "/settings/assistant/voice";
  if (path === "/engines" || path === "/models") return viewer.canManageHousehold ? "/settings/ai-media/models" : PERSONAL_DEFAULT;
  if (path === "/devices") return "/settings/account/profile";
  return undefined;
}

export function customizeTarget(band: "child" | "teen" | "adult"): string {
  return band === "child" ? "/settings/assistant/chat" : "/settings/assistant/skills";
}

/** The live alias map behind `App.tsx`'s `AliasRedirect`: an old path and where it lands. A path with no entry lands on itself. */
export function aliasTarget(path: string, viewer: { canManageHousehold: boolean }): string {
  const fixed: Record<string, string> = {
    "/settings/offline-data": "/settings/ai-media/books",
    "/conversations": "/chat",
    "/settings/users": settingsPath("household", "people"),
    // Keep the area in Settings; its Manage links lead to the standalone pages.
    "/settings/commands": settingsPath("home-voice", "commands"),
    "/settings/repairs": "/settings/system/updates",
    "/settings/updates": "/updates",
    // AUDIT-UI-01: radio is a page of the Audio app (its Radio tab), not an app of its own.
    "/apps/radio": "/apps/audio/radio",
  };
  return fixed[path]
    ?? (path === "/settings/models" ? retiredManagePageTarget("/models", viewer) : undefined)
    ?? (path === "/settings/voices" ? retiredManagePageTarget("/voices", viewer) : undefined)
    ?? path;
}
