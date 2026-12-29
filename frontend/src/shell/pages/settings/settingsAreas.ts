import { areaText } from "../../../lib/settingCopy";
import areasFile from "@maipai/spec/settings/areas.json";
import { applyHomeAreaLayout, HOME_SUB_PAGES } from "@maipai/home-backend/src/lib/settingsSubPages";
import type { SettingsAreaDef } from "@maipai/ui/src/settings/settingsAudience";

const clockArea: SettingsAreaDef = {
  id: "clock", title: "Clock", audience: { min_role: "child" },
  groups: [{ label: "Clock", sections: ["clock"] }],
  sections: [{ id: "clock", label: "Clock", icon: "clock", kind: "keys", scope: "person", cards: [{ scope: "person", group: "person.clock", label: "Alarms" }] }],
};

function devicesSection(section: SettingsAreaDef["sections"][number]): SettingsAreaDef["sections"][number] {
  const robots = { min_role: "admin" as const, needs: ["robots.enabled"] };
  // The robot's settings pages (and the ones that open from them) are the spec's.
  const settingsPages = section.pages ?? [];
  return {
    ...section,
    lead_view: undefined,
    cards: [],
    ...(section.detail ? { detail: { ...section.detail, tabs: [] } } : {}),
    pages: [
      { id: "robots", label: "Robots", view: "home.devices_admin", ...robots },
      { id: "computers", label: "Computers", view: "home.computers_admin", min_role: "admin" },
      { id: "who-connected", label: "Who is connected", view: "home.agent_admin_status", min_role: "admin" },
      // No `needs` here: the Robots on/off switch lives on this page, and each card keeps its own gate.
      ...settingsPages,
      { id: "places", label: "Places", view: "home.places_admin", ...robots },
      { id: "connectors", label: "Connectors", view: "home.connectors_admin", ...robots },
      { id: "robot-password", label: "Robot password", view: "home.robot_password_admin", ...robots },
    ],
  };
}

export const SETTINGS_AREAS: SettingsAreaDef[] = [...(areasFile.areas as unknown as SettingsAreaDef[]), clockArea].map((area) => ({
  ...area,
  sections: area.sections.map((section): SettingsAreaDef["sections"][number] => {
    // SETTINGS-RD-07: Devices is rows that open detail pages; the robot's old tabs are pages too.
    if (area.id === "settings" && section.id === "devices") return devicesSection(section);
    const pages = [...(section.pages ?? [])];
    const addPage = (id: string, label: string, page: Record<string, unknown>) => {
      const index = pages.findIndex((candidate) => candidate.id === id);
      const value = { id, label, ...page } as NonNullable<typeof section.pages>[number];
      if (index < 0) pages.push(value); else pages[index] = { ...pages[index]!, ...value };
    };
    if (area.id === "settings" && section.id === "ai-media") {
      const models = pages.find((page) => page.id === "models");
      if (models) models.cards = (models.cards ?? []).filter((card) => !["ai.glance", "ai.always_on"].includes(card.view ?? ""));
    }
    if (area.id === "settings" && section.id === "assistant") {
      const listening = pages.find((page) => page.id === "music");
      if (listening) listening.bands = ["adult"];
      const chatPage = pages.find((page) => page.id === "chat");
      if (chatPage) chatPage.cards = (chatPage.cards ?? []).filter((card) => card.group !== "person.chat");
      if (chatPage) chatPage.cards = [...(chatPage.cards ?? []), { label: "Chat", group: "person.chat", scope: "person", bands: ["teen", "adult"] }];
    }
    if (area.id === "settings" && section.id === "people-safety") {
      addPage("without-asking", "What it may do without asking", { view: "home.without_asking", min_role: "adult" });
      addPage("notice", "What Home may notice", { cards: [{ label: "What Home may notice", group: "household.notice", scope: "household", min_role: "admin" }], min_role: "admin" });
      addPage("people", "People", { view: "home.users_admin", min_role: "admin" });
    }
    if (area.id === "settings" && section.id === "connections") {
      addPage("home-assistant", "Home Assistant", { cards: [{ label: "Home Assistant", group: "household.integrations", scope: "household", min_role: "admin" }] });
      addPage("cameras", "Cameras (Frigate)", { cards: [{ label: "Cameras (Frigate)", group: "household.service_cameras", scope: "household", min_role: "admin" }], min_role: "admin" });
      addPage("plex", "Plex and Overseerr", { cards: [{ label: "Plex and Overseerr", group: "household.service_media", scope: "household", min_role: "admin" }], min_role: "admin" });
      addPage("storage-files", "Storage and files", { cards: [{ label: "Storage and files", group: "household.service_storage", scope: "household", min_role: "admin" }], min_role: "admin" });
      addPage("other", "Other services", { cards: [{ label: "Other services", group: "household.service_other", scope: "household", min_role: "admin" }], min_role: "admin" });
      addPage("mail-checks", "Mail checks", { cards: [{ label: "Mail checks", group: "household.service_mail", scope: "household", min_role: "admin" }], min_role: "admin" });
      addPage("telegram", "Telegram", { cards: [{ label: "Telegram", group: "household.notifications", scope: "household", min_role: "admin" }], min_role: "admin" });
      addPage("stack-connections", "Engine computer connections", { view: "home.stack_connections", min_role: "admin" });
      addPage("stack-notifications", "Engine computer notifications", { view: "home.stack_notifications", min_role: "admin" });
      addPage("mail-calendar", "Mail and calendar", { cards: [{ label: "Mail and calendar sign-in", group: "household.account_clients", scope: "household", min_role: "admin" }, { label: "Your connections", group: "person.integrations", scope: "person" }] });
    }
    if (area.id === "settings" && section.id === "privacy-memory") {
      section.cards = (section.cards ?? []).map((card) => ({ ...card, links: card.links?.map((link) => link.label === "Signed-in devices" ? { ...link, href: "/settings/account/profile/devices" } : link) }));
      addPage("memories", "Memories", { view: "account.memories" });
      addPage("advanced", "Advanced", { cards: [{ label: "Session lock", group: "person.security", scope: "person", levels: ["expert"], min_role: "admin" }, { label: "AI developer settings", group: "household.ai_developer", scope: "household", levels: ["expert"], min_role: "admin" }], min_role: "admin" });
    }
    if (area.id === "settings" && section.id === "system") {
      // One home: the AI developer keys live on Privacy and memory, Advanced.
      const developer = pages.find((page) => page.id === "developer");
      if (developer) developer.cards = (developer.cards ?? []).filter((card) => card.group !== "household.ai_developer");
      if (developer) developer.cards = [...(developer.cards ?? []), { label: "Assistant access", view: "home.assistant_keys", min_role: "admin" }];
      // Drives are chosen per AI feature on AI and models; Storage links there (one home).
      const storage = pages.find((page) => page.id === "storage");
      if (storage) storage.cards = [...(storage.cards ?? []), { label: "AI model drives", min_role: "admin", links: [{ label: "Where AI models are stored", href: "/settings/ai-media/models" }] }];
    }
    if (area.id === "settings" && section.id === "account") {
      // The terminal switch sits with the coding keys, as it did on the old Coding tab.
      const coding = pages.find((page) => page.id === "coding");
      if (coding) coding.cards = [...(coding.cards ?? []), { label: "Terminal", group: "person.coding", scope: "person", needs: ["coding.allowed_for_me"] }];
      addPage("agent-accounts", "Agent accounts", { view: "account.agent_accounts", min_role: "adult", needs: ["coding.allowed_for_me"] });
      addPage("agent-usage", "Agent usage", { view: "account.agent_usage", min_role: "adult", needs: ["coding.allowed_for_me"] });
    }
    if (area.id === "settings" && section.id === "system") {
      addPage("stack-admin", "Open Stack admin", { view: "home.stack_admin_link", min_role: "admin" });
    }
    if (area.id === "settings") for (const added of HOME_SUB_PAGES[section.id] ?? []) if (!pages.some((page) => page.id === added.id)) pages.push(added as (typeof pages)[number]);
    return ({
    ...section,
    pages: area.id === "settings" ? applyHomeAreaLayout(section.id, pages) : pages,
    // STACK-MENU-SYNC-01: the Models tab draws the AI and models page itself (`home.engine_admin`), so its glance and always-on cards are not drawn a second time.
    ...(section.cards ? { cards: [...section.cards.filter((card) => card.group !== "household.news").map((card) => ({
      ...card,
      ...(card.links ? { links: card.links.filter((link) => !(section.id === "people-safety" && link.href === "/users")).map((link) => link.label === "Memories" ? { ...link, href: "/settings/privacy-memory/memories" } : link) } : {}),
    })), ...(section.id === "connections" ? [
      { label: "Cameras (Frigate)", group: "household.service_cameras", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
      { label: "Plex and Overseerr", group: "household.service_media", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
      { label: "Storage and files", group: "household.service_storage", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
      { label: "Other services", group: "household.service_other", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
      { label: "Mail checks", group: "household.service_mail", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
    ] : [])] } : {}),
    
  }); }),
}));

SETTINGS_AREAS.push({ id: "house", title: "House", audience: { min_role: "admin" }, groups: [{ label: "House", sections: ["house"] }], sections: [{ id: "house", label: "House", icon: "house", kind: "view", view: "home.house_admin", min_role: "admin" }] } as SettingsAreaDef);

// SCHEDULED-JOBS-01 part C: Routines, the person's own scheduled and standing jobs. For a household adult: a teen or
// a child does not see the area at all (areaAllows reads `audience.min_role`).
SETTINGS_AREAS.push({ id: "routines", title: "Routines", audience: { min_role: "adult" }, groups: [{ label: "Routines", sections: ["routines"] }], sections: [{ id: "routines", label: "Routines", icon: "clock", kind: "view", view: "home.routines", min_role: "adult" }] } as SettingsAreaDef);

/** The area with every title and label in the active language (the spec English is the key; an unknown label stays English). */
function localizeArea<T>(node: T): T {
  if (Array.isArray(node)) return node.map(localizeArea) as T;
  if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, (k === "title" || k === "label") && typeof v === "string" ? areaText(v) : localizeArea(v)])) as T;
  return node;
}

export function settingsArea(id: string | undefined): SettingsAreaDef | undefined {
  const area = SETTINGS_AREAS.find((candidate) => candidate.id === id);
  return area && localizeArea(area);
}

/** `/settings/<section>[/<detailId>][?tab=<tab>][#<key>]`. */
export function settingsPath(section?: string, tab?: string, key?: string, detailId?: string): string {
  const path = `/settings${section ? `/${section}` : ""}${detailId ? `/${encodeURIComponent(detailId)}` : ""}`;
  const query = tab ? `?tab=${encodeURIComponent(tab)}` : "";
  return `${path}${query}${key ? `#${key}` : ""}`;
}

export function placeForGroup(group: string, scope: "household" | "person" | "device"): { area: string; section: string; page?: string; tab?: string } | undefined {
  for (const area of SETTINGS_AREAS) for (const section of area.sections) {
    const card = (section.cards ?? []).find((candidate) => candidate.group === group && candidate.scope === scope && !candidate.levels);
    if (card) return { area: area.id, section: section.id, tab: card.tab };
    for (const page of section.pages ?? []) {
      const pageCard = (page.cards ?? []).find((candidate) => candidate.group === group && candidate.scope === scope && !candidate.levels);
      if (pageCard) return { area: area.id, section: section.id, page: page.id };
    }
  }
  return undefined;
}
