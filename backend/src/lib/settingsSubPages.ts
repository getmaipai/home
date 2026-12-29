// SETTINGS-RD-08: the detail pages for groups Home alone declares (the spec's areas.json holds the rest). The one definition, read by the
// server's areas (settingsAreas.ts, search and the page check) and by the client's (settingsAreas.ts in the frontend).
import type { AreaCard, AreaPage, Role, Scope } from "@maipai/spec/settings/areas-check.js";

const page = (id: string, label: string, parent: string | undefined, group: string, scope: Scope, min_role?: Role): AreaPage => ({
  id, label, ...(parent ? { parent } : {}), ...(min_role ? { min_role } : {}),
  cards: [{ label, group, scope, ...(min_role ? { min_role } : {}) }],
});
const house = (id: string, label: string, parent: string | undefined, group: string) => page(id, label, parent, group, "household", "admin");

// FAMILY-CAL-01: the free/busy opt-in's page. `needs` is true only where the person may use the calendar (the hub's
// mayShareFreeBusy), so nobody else gets the page. The one placement of the person.calendar group.
const calendarPage = {
  id: "calendar", label: "Calendar", needs: ["calendar.eligible"],
  cards: [{ label: "Calendar", group: "person.calendar", scope: "person" as const, needs: ["calendar.eligible"] }],
} as AreaPage;

export const HOME_SUB_PAGES: Readonly<Record<string, readonly AreaPage[]>> = {
  account: [calendarPage],
  notifications: [
    page("alarms", "Alarms and reminders", undefined, "person.clock", "person"),
    page("bark", "Bark on iPhone", undefined, "person.notify_bark", "person"),
    page("mail-alerts", "Mail and calendar alerts", undefined, "person.notify_mail", "person", "adult"),
    page("brief", "Brief and follow-ups", undefined, "person.notify_brief", "person", "teen"),
    // Approval requests and birthday band changes are only ever sent to adults, so only adults are offered the switches.
    page("telegram-adults", "Approvals and family changes", "telegram", "person.telegram_adults", "person", "adult"),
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
    page("mail-people", "Email people", "mail-calendar", "person.mail", "person", "admin"),
    page("your-keys", "Your keys", "mail-calendar", "person.integrations_keys", "person", "admin"),
  ],
  system: [
    house("storage-library", "What each library keeps", "storage", "household.storage_library"),
    house("storage-thresholds", "Library warnings", "storage-library", "household.storage_thresholds"),
  ],
};

type LayoutPage = AreaPage & { bands?: AreaCard["bands"]; needs?: string[]; view?: string };

/** Home's own placement on top of the spec's and Home's pages, for one section of the Settings area: at most ten rows on a page
 * (a child page's link is a row) and no page that opens empty. One definition for the server's areas and the client's. */
export function applyHomeAreaLayout<T extends object>(sectionId: string, sectionPages: readonly T[]): T[] {
  const pages = structuredClone(sectionPages) as unknown as LayoutPage[];
  const find = (id: string) => pages.find((candidate) => candidate.id === id);
  const move = (id: string, parent: string) => { const found = find(id); if (found) found.parent = parent; };
  const gate = (id: string, extra: { min_role?: Role; needs?: string[] }) => {
    const found = find(id);
    if (!found) return;
    Object.assign(found, extra);
    found.cards = (found.cards ?? []).map((card) => ({ ...card, ...extra }));
  };
  const add = (added: LayoutPage) => { if (!find(added.id)) pages.push(added); };
  const drop = (id: string, group: string) => { const found = find(id); if (found) found.cards = (found.cards ?? []).filter((card) => card.group !== group); };
  if (sectionId === "ai-media") {
    move("coding-experiments", "advanced");
    drop("coding", "household.coding_people");
    add({ id: "coding-setup", label: "Coding setup", parent: "coding", min_role: "admin", view: "home.coding_setup" });
    add({ ...house("coding-people", "Who can use Coding", "coding", "household.coding_people"), view: "home.coding_people" });
    drop("books", "household.reference");
    add(house("book-downloads", "Book downloads", "advanced", "household.reference"));
  }
  if (sectionId === "assistant") {
    const synths = find("synths");
    if (synths) synths.bands = ["adult"];
    const personality = find("personality");
    if (personality && !personality.cards?.some((card) => card.group === "household.chat")) personality.cards = [...(personality.cards ?? []), { label: "Companion tone", group: "household.chat", scope: "household", min_role: "admin" }];
  }
  if (sectionId === "connections") move("mail-checks", "mail-calendar");
  if (sectionId === "system") move("developer", "advanced");
  if (sectionId === "notifications") {
    // Backups, engine, model download, Repairs and Home update messages are the admins'. Coding messages need coding access.
    gate("telegram-system", { min_role: "admin" });
    gate("telegram-coding", { needs: ["coding.allowed_for_me"] });
  }
  if (sectionId === "people-safety") gate("without-asking", { min_role: "admin" });
  return pages as unknown as T[];
}
