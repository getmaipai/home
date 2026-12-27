// SETTINGS-RD-08: the detail pages for groups Home alone declares (the spec's areas.json holds the rest). The one definition, read by the
// server's areas (settingsAreas.ts, search and the page check) and by the client's (settingsAreas.ts in the frontend).
import type { AreaPage, Role, Scope } from "@maipai/spec/settings/areas-check.js";

const page = (id: string, label: string, parent: string | undefined, group: string, scope: Scope, min_role?: Role): AreaPage => ({
  id, label, ...(parent ? { parent } : {}), ...(min_role ? { min_role } : {}),
  cards: [{ label, group, scope, ...(min_role ? { min_role } : {}) }],
});
const house = (id: string, label: string, parent: string | undefined, group: string) => page(id, label, parent, group, "household", "admin");

export const HOME_SUB_PAGES: Readonly<Record<string, readonly AreaPage[]>> = {
  notifications: [
    page("bark", "Bark on iPhone", undefined, "person.notify_bark", "person"),
    page("mail-alerts", "Mail and calendar alerts", undefined, "person.notify_mail", "person"),
    page("brief", "Brief and follow-ups", undefined, "person.notify_brief", "person"),
  ],
  "people-safety": [
    house("notice-care", "Care notices", "notice", "household.notice_care"),
    house("notice-learning", "Learning about people", "notice", "household.notice_learning"),
  ],
  "ai-media": [
    house("advanced-tools", "Tool limits", "advanced", "household.ai_tools"),
    house("coding-experiments", "Experiments", "coding", "household.coding_experiments"),
    house("podcast-skipping", "Podcast skipping", "music", "household.podcast_skip"),
    house("podcast-shows", "Show by show", "podcast-skipping", "household.podcast_skip_shows"),
  ],
  connections: [
    house("home-assistant-advanced", "Home Assistant sign-in", "home-assistant", "household.integrations_advanced"),
    house("bark-server", "Bark server", undefined, "household.service_bark"),
    // The connections section is an admin's: the page is too, so it is never broader than before.
    page("your-keys", "Your keys", "mail-calendar", "person.integrations_keys", "person", "admin"),
  ],
  system: [
    house("storage-library", "What each library keeps", "storage", "household.storage_library"),
    house("storage-thresholds", "Library warnings", "storage-library", "household.storage_thresholds"),
  ],
};
