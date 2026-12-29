// APP-SET-01: the spec's settings areas (settings/areas.json, SPEC-SETAREA-01)
// read on the server, so global search can link a setting to the page that
// really draws it and hide what the viewer's page would hide. The areas file
// is the one definition of where a registry key lives (principle 4): this
// module only reads it. The audience rules mirror the kit's
// settingsAudience.ts (role ladder, bands, needs); the kit is a React
// package the backend does not import, so the few lines are repeated here
// and the search tests hold the two to the same answers.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import type { AreasFile, AreaCard, AreaSection, SettingsArea, Role, Band } from "@maipai/spec/settings/areas-check.js";
import { SPEC_DIR } from "./specDir.js";
import { speakerAgeBand } from "./ageBand";
import { minorVisibleSettingKeys } from "./settingsMinorSnapshot";
import { listActivePeople } from "./access";
import { listDevicesByKind } from "./devices";
import { getHouseholdSettingValue, mayShareFreeBusy } from "@/lib/settings";
import { areWakewordAssetsInstalled } from "./wakewordAssets";
import { applyHomeAreaLayout, HOME_SUB_PAGES } from "./settingsSubPages";
import { codeAdmission } from "@/lib/apiKeys";
import { listApiKeys } from "@/lib/apiKeys";
import type { PersonRow } from "@/types";

const ROLE_LADDER: readonly Role[] = ["owner", "admin", "adult", "teen", "child", "guest"];

let cached: AreasFile | null = null;
export function getSettingsAreas(): AreasFile {
  if (!cached) {
    cached = JSON.parse(readFileSync(join(SPEC_DIR, "settings", "areas.json"), "utf-8")) as AreasFile;
    // NEWS-03, spec-owed: the News package owns this card now (SETTINGS rule 1).
    for (const area of cached.areas) for (const section of area.sections) {
      if (section.cards) section.cards = section.cards.filter((card) => card.group !== "household.news");
    }
    // One home: the AI developer keys live on Privacy and memory, Advanced (settings redesign, section 3).
    const systemSection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "system");
    const developerPage = systemSection?.pages?.find((candidate) => candidate.id === "developer");
    if (developerPage) developerPage.cards = (developerPage.cards ?? []).filter((card) => card.group !== "household.ai_developer");
    // The menu draws Agent accounts under Account (frontend settingsAreas.ts); messages and search name it too.
    const accountSection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "account");
    if (accountSection?.pages && !accountSection.pages.some((candidate) => candidate.id === "agent-accounts")) {
      accountSection.pages = [...accountSection.pages, { id: "agent-accounts", label: "Agent accounts", view: "account.agent_accounts", min_role: "adult", needs: ["coding.allowed_for_me"] } as NonNullable<typeof accountSection.pages>[number]];
    }
    // Groups whose rows are drawn outside the settings pages, so no page places them.
    cached.not_placed = [
      ...cached.not_placed,
      { scope: "household", group: "companions", reason: "Speech sound rates are set on each companion's own page." },
      { scope: "person", group: "person.rest", reason: "A parent sets quiet time and study on the child's Family page; the person never sees it." },
      { scope: "person", group: "weather", reason: "Drawn by the Weather app's own settings." },
      { scope: "household", group: "household.weather", reason: "Drawn by the Weather app's own settings." },
      { scope: "person", group: "news", reason: "Drawn by the News app's own settings." },
      { scope: "person", group: "maps", reason: "Maps has no app yet (PLACE-MAPS-01); there is nothing to draw its two keys with." },
    ];
    // ACCT-UI-02, MAIL-SEND-ALLOWLIST-01: Home-owned cards on the Apps integrations tab until a shared spec tag carries them.
    const appsSection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "connections");
    const page = (id: string) => appsSection?.pages?.find((candidate) => candidate.id === id);
    for (const card of [
      { label: "Mail and calendar sign-in", group: "household.account_clients", scope: "household", tab: "integrations" },
      { label: "Your connections", group: "person.integrations", scope: "person", tab: "integrations" },
    ]) {
      if (page("mail-calendar") && !page("mail-calendar")!.cards?.some((existing) => existing.group === card.group)) {
        page("mail-calendar")!.cards = [...(page("mail-calendar")!.cards ?? []), card as AreaCard];
      }
    }
    for (const card of [
      { label: "Cameras (Frigate)", group: "household.service_cameras" },
      { label: "Plex and Overseerr", group: "household.service_media" },
      { label: "Storage and files", group: "household.service_storage" },
      { label: "Other services", group: "household.service_other" },
      { label: "Mail checks", group: "household.service_mail" },
    ]) {
      const pageId = ({ "household.service_cameras": "cameras", "household.service_media": "plex", "household.service_storage": "storage-files", "household.service_other": "other", "household.service_mail": "mail-checks" } as Record<string, string>)[card.group]!;
      const target = page(pageId);
      if (target && !target.cards?.some((existing) => existing.group === card.group)) {
        target.cards = [...(target.cards ?? []), { ...card, scope: "household", min_role: "admin" } as NonNullable<typeof target.cards>[number]];
      }
    }
    const privacySection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "people-safety");
    const notice = privacySection?.pages?.find((candidate) => candidate.id === "notice");
    if (notice && !notice.cards?.some((card) => card.group === "household.notice")) {
      notice.cards = [...(notice.cards ?? []), { label: "What Home may notice", group: "household.notice", scope: "household", min_role: "admin" } as NonNullable<typeof notice.cards>[number]];
    }
    const dataSection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "privacy-memory");
    const memories = dataSection?.pages?.find((candidate) => candidate.id === "memories");
    if (memories && !memories.cards?.some((card) => card.group === "person.memory")) {
      memories.cards = [...(memories.cards ?? []), { label: "Memory", group: "person.memory", scope: "person" } as NonNullable<typeof memories.cards>[number]];
    }
    // COMP-07: the household's companion-tone switch sits in the Chat section for owners and admins, until a spec tag carries it.
    const chatSection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "assistant");
    const personality = chatSection?.pages?.find((candidate) => candidate.id === "personality");
    if (personality && !personality.cards?.some((card) => card.group === "household.chat")) {
      personality.cards = [...(personality.cards ?? []), { label: "Companion tone", group: "household.chat", scope: "household", min_role: "admin" } as NonNullable<typeof personality.cards>[number]];
    }
    const settings = cached.areas.find((area) => area.id === "settings");
    const section = (id: string) => settings?.sections.find((candidate) => candidate.id === id);
    const ensurePage = (sectionId: string, id: string, label: string, min_role: Role = "admin") => {
      const parent = section(sectionId);
      if (!parent) return undefined;
      let target = parent.pages?.find((candidate) => candidate.id === id);
      if (!target) { target = { id, label, min_role, cards: [] }; parent.pages = [...(parent.pages ?? []), target]; }
      return target;
    };
    const addPageCard = (sectionId: string, pageId: string, label: string, group: string, scope: "household" | "person", min_role: Role = "admin") => {
      const target = ensurePage(sectionId, pageId, label, min_role);
      if (target && !target.cards?.some((card) => card.group === group)) target.cards = [...(target.cards ?? []), { label, group, scope, min_role }];
    };
    for (const [id, label, group] of [
      ["cameras", "Cameras (Frigate)", "household.service_cameras"], ["plex", "Plex and Overseerr", "household.service_media"],
      ["storage-files", "Storage and files", "household.service_storage"], ["other", "Other services", "household.service_other"], ["mail-checks", "Mail checks", "household.service_mail"],
    ]) addPageCard("connections", id!, label!, group!, "household");
    addPageCard("people-safety", "notice", "What Home may notice", "household.notice", "household");
    addPageCard("assistant", "personality", "Companion tone", "household.chat", "household");
    addPageCard("privacy-memory", "memories", "Memory", "person.memory", "person", "guest");
    addPageCard("connections", "mail-calendar", "Your connections", "person.integrations", "person", "guest");
    for (const [sectionId, extra] of Object.entries(HOME_SUB_PAGES)) {
      const target = section(sectionId);
      if (target) target.pages = [...(target.pages ?? []), ...structuredClone(extra.filter((added) => !target.pages?.some((existing) => existing.id === added.id)))];
    }
    for (const target of settings?.sections ?? []) if (target.pages) target.pages = applyHomeAreaLayout(target.id, target.pages);
    // ALARM-06: Clock is Home-owned until the settings area is carried by a shared spec tag.
    if (!cached.areas.some((area) => area.id === "clock")) cached.areas.push({
      id: "clock", title: "Clock", audience: { min_role: "child" }, groups: [{ label: "Clock", sections: ["clock"] }],
      sections: [{ id: "clock", label: "Clock", kind: "keys", cards: [{ scope: "person", group: "person.clock", label: "Alarms" }] }],
    } as AreasFile["areas"][number]);
  }
  return cached;
}

export interface SettingsViewer {
  role: Role;
  band: Band;
  capabilities: ReadonlySet<string>;
}

/** The viewer as the settings areas see them: role, age band (the stricter of
 * role and birthdate) and the capabilities a `needs` list can name. */
export function settingsViewerFor(actor: PersonRow): SettingsViewer {
  const capabilities = new Set<string>();
  if (areWakewordAssetsInstalled()) capabilities.add("wakeword.assets");
  if (listDevicesByKind("robot").length > 0) capabilities.add("robot.paired");
  if (getHouseholdSettingValue("home.robots.enabled") === true) capabilities.add("robots.enabled");
  if (listActivePeople().some((p) => p.role === "child")) capabilities.add("household.has_child");
  // The same answer as GET /api/settings/coding-access gives the client.
  if (codeAdmission(actor) === "ok" || listApiKeys(actor).some((key) => key.scopes.includes("code") && key.status !== "revoked" && key.status !== "expired")) capabilities.add("coding.allowed_for_me");
  if (mayShareFreeBusy(actor)) capabilities.add("calendar.eligible");
  return { role: actor.role as Role, band: speakerAgeBand(actor, new Date()), capabilities };
}

interface Gate { min_role?: Role; bands?: readonly Band[]; needs?: readonly string[] }

function allows(viewer: SettingsViewer, gate: Gate): boolean {
  if (gate.min_role && ROLE_LADDER.indexOf(viewer.role) > ROLE_LADDER.indexOf(gate.min_role)) return false;
  if (gate.bands && gate.bands.length > 0 && !gate.bands.includes(viewer.band)) return false;
  if (gate.needs && gate.needs.some((need) => !viewer.capabilities.has(need))) return false;
  return true;
}

export interface SettingPlace { area: string; section: string; card: string; page?: string; tab?: string }

/** Where the viewer finds a registry key: the area, section and card whose
 * card draws its group at its scope, at the key's level, with every gate on
 * the path open to the viewer. Undefined when the viewer has no page that
 * shows it (hidden is hidden: it is not a search result either). Expert keys
 * are never placed here, matching search's own disclosure rule. */
export function placeSetting(key: SettingsKey, viewer: SettingsViewer): SettingPlace | undefined {
  if (key.level === "expert") return undefined;
  // A child or teen is never shown more than the old Settings page showed them.
  const minorKeys = minorVisibleSettingKeys(viewer.band);
  if (minorKeys && !minorKeys.has(key.key)) return undefined;
  for (const area of getSettingsAreas().areas as SettingsArea[]) {
    if (!allows(viewer, area.audience)) continue;
    for (const section of area.sections as AreaSection[]) {
      if (section.kind !== "keys" || !allows(viewer, section)) continue;
      for (const card of (section.cards ?? []) as AreaCard[]) {
        if (card.group !== key.lives_in || card.scope !== key.scope || !allows(viewer, card)) continue;
        if (card.levels && !card.levels.includes(key.level as never)) continue;
        return { area: area.id, section: section.id, card: card.label, ...(card.tab ? { tab: card.tab } : {}) };
      }
      for (const page of section.pages ?? []) {
        if (!allows(viewer, page)) continue;
        for (const card of (page.cards ?? []) as AreaCard[]) {
          if (card.group !== key.lives_in || card.scope !== key.scope || !allows(viewer, card)) continue;
          if (card.levels && !card.levels.includes(key.level as never)) continue;
          return { area: area.id, section: section.id, page: page.id, card: card.label };
        }
      }
    }
  }
  return undefined;
}

export function settingHref(place: SettingPlace, key: string): string {
  return `/settings/${place.section}${place.page ? `/${place.page}` : ""}${place.tab ? `?tab=${encodeURIComponent(place.tab)}` : ""}#${key}`;
}
