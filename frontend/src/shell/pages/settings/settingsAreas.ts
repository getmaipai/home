import { areaText } from "../../../lib/settingCopy";
import areasFile from "@maipai/spec/settings/areas.json";
import type { SettingsAreaDef } from "@maipai/ui/src/settings/settingsAudience";

const clockArea: SettingsAreaDef = {
  id: "clock", title: "Clock", audience: { min_role: "child" },
  groups: [{ label: "Clock", sections: ["clock"] }],
  sections: [{ id: "clock", label: "Clock", icon: "clock", kind: "keys", scope: "person", cards: [{ scope: "person", group: "person.clock", label: "Alarms" }] }],
};

export const SETTINGS_AREAS = [...(areasFile.areas as unknown as SettingsAreaDef[]), clockArea].map((area) => ({
  ...area,
  sections: area.sections.map((section) => ({
    ...section,
    ...(section.kind === "keys" && (!(section.cards?.length) && section.tabs?.some((tab) => tab.view)) ? { kind: "view" as const } : {}),
    ...(section.id === "apps" && section.tabs ? { tabs: section.tabs.map((tab) => ({ ...tab, ...(tab.id === "robot" ? { view: "home.devices_admin" } : {}) })) } : {}),
    ...(section.id === "household" && section.tabs ? { tabs: section.tabs.map((tab) => tab.id === "people" ? { ...tab, view: "home.users_admin" } : tab) } : {}),
    ...(section.id === "advanced" ? { tabs: section.tabs?.map((tab) => tab.id === "developer" ? { ...tab, view: "home.routing_stats" } : tab) } : {}),
    ...(section.id === "data" ? { tabs: section.tabs?.filter((tab) => tab.id !== "developer").map((tab) => tab.id === "data" ? { ...tab, view: "account.memories" } : tab) } : {}),
    // STACK-MENU-SYNC-01: the Models tab draws the AI and models page itself (`home.engine_admin`), so its glance and always-on cards are not drawn a second time.
    ...(section.cards ? { cards: [...section.cards.filter((card) => card.group !== "household.news" && !(section.id === "stack" && ["ai.glance", "ai.always_on"].includes(card.view ?? ""))).map((card) => ({
      ...card,
      ...(card.links ? { links: card.links.map((link) => link.label === "Memories" ? { ...link, href: "/settings/data?tab=data" } : link) } : {}),
    })), ...(section.id === "apps" ? [
      { label: "Cameras (Frigate)", group: "household.service_cameras", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
      { label: "Plex and Overseerr", group: "household.service_media", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
      { label: "Storage and files", group: "household.service_storage", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
      { label: "Other services", group: "household.service_other", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
      { label: "Mail checks", group: "household.service_mail", scope: "household" as const, min_role: "admin" as const, tab: "integrations" },
    ] : [])] } : {}),
    // ASSIST-SETTINGS-01: the do, ask or never rules sit where a person looks for limits, not only among the Stack's AI settings.
    // COMP-07: the household's companion-tone switch, for owners and admins, beside the person's own companion choices.
    ...(section.id === "chat" ? { cards: [...(section.cards ?? []), { label: "Companion tone", group: "household.chat", scope: "household" as const, min_role: "admin" as const, tab: "personalization" }, { label: "Terminal", group: "person.coding", scope: "person" as const, tab: "coding", needs: ["coding.allowed_for_me"] }] } : {}),
    ...(section.id === "privacy" ? { cards: [...(section.cards ?? []), { label: "What Home may notice", group: "household.notice", scope: "household" as const, min_role: "admin" as const, tab: "privacy" }, { label: "What it may do without asking", view: "home.without_asking", tab: "privacy", min_role: "adult" as const }] } : {}),
  })),
}));

SETTINGS_AREAS.push({ id: "house", title: "House", audience: { min_role: "admin" }, groups: [{ label: "House", sections: ["house"] }], sections: [{ id: "house", label: "House", icon: "house", kind: "view", view: "home.house_admin", min_role: "admin" }] } as SettingsAreaDef);

// PC-GRANTS-01 slice 6: who may reach which computer, for owners and admins: a page of The home, after the household.
for (const area of SETTINGS_AREAS.filter((candidate) => candidate.id === "settings")) {
  area.sections.push({ id: "computers", label: "Computers", icon: "laptop", scope: "household", kind: "view", view: "home.computers_admin", min_role: "admin" } as SettingsAreaDef["sections"][number]);
  area.sections.push({ id: "agent-admin-status", label: "Who is connected", icon: "users", scope: "household", kind: "view", view: "home.agent_admin_status", min_role: "admin" } as SettingsAreaDef["sections"][number]);
  area.groups = area.groups.map((group) => ({ ...group, sections: group.sections.flatMap((id) => (id === "household" ? [id, "computers", "agent-admin-status"] : [id])) }));
}

// CODE-REVAMP-E: Accounts and Usage for the coding agents, in a group of their own. Both need the person's coding access (the same capability as the Terminal
// tab) and an adult role, so a coding-off adult never sees them and a child or teen never does, with or without the capability. Phase 1 draws fixture data.
for (const area of SETTINGS_AREAS.filter((candidate) => candidate.id === "settings")) {
  const gate = { scope: "person" as const, kind: "view" as const, min_role: "adult" as const, needs: ["coding.allowed_for_me"] };
  area.sections.push(
    { id: "agent-accounts", label: "Accounts", icon: "key", view: "account.agent_accounts", ...gate } as SettingsAreaDef["sections"][number],
    { id: "agent-usage", label: "Usage", icon: "gauge", view: "account.agent_usage", ...gate } as SettingsAreaDef["sections"][number],
  );
  area.groups = [...area.groups.slice(0, 1), { label: "Coding agents", sections: ["agent-accounts", "agent-usage"] }, ...area.groups.slice(1)];
}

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

export function placeForGroup(group: string, scope: "household" | "person" | "device"): { area: string; section: string; tab?: string } | undefined {
  for (const area of SETTINGS_AREAS) for (const section of area.sections) {
    const card = (section.cards ?? []).find((candidate) => candidate.group === group && candidate.scope === scope && !candidate.levels);
    if (card) return { area: area.id, section: section.id, tab: card.tab };
  }
  return undefined;
}
