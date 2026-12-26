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
import { getHouseholdSettingValue } from "@/lib/settings";
import { areWakewordAssetsInstalled } from "./wakewordAssets";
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
    // ACCT-UI-02, MAIL-SEND-ALLOWLIST-01: Home-owned cards on the Apps integrations tab until a shared spec tag carries them.
    const appsSection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "apps" && section.cards);
    for (const card of [
      { label: "Mail and calendar sign-in", group: "household.account_clients", scope: "household", tab: "integrations", collapsed: true },
      { label: "Your connections", group: "person.integrations", scope: "person", tab: "integrations" },
    ]) {
      if (appsSection?.cards && !appsSection.cards.some((existing) => existing.group === card.group)) {
        appsSection.cards.push(card as NonNullable<typeof appsSection.cards>[number]);
      }
    }
    for (const card of [
      { label: "Cameras (Frigate)", group: "household.service_cameras" },
      { label: "Plex and Overseerr", group: "household.service_media" },
      { label: "Storage and files", group: "household.service_storage" },
      { label: "Other services", group: "household.service_other" },
      { label: "Mail checks", group: "household.service_mail" },
    ]) {
      if (appsSection?.cards && !appsSection.cards.some((existing) => existing.group === card.group)) {
        appsSection.cards.push({ ...card, scope: "household", min_role: "admin", tab: "integrations" } as NonNullable<typeof appsSection.cards>[number]);
      }
    }
    const privacySection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "privacy" && section.cards);
    if (privacySection?.cards && !privacySection.cards.some((card) => card.group === "household.notice")) {
      privacySection.cards.push({ label: "What Home may notice", group: "household.notice", scope: "household", min_role: "admin", tab: "privacy" } as NonNullable<typeof privacySection.cards>[number]);
    }
    const dataSection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "data" && section.cards);
    if (dataSection?.cards && !dataSection.cards.some((card) => card.group === "person.memory")) {
      dataSection.cards.push({ label: "Memory", group: "person.memory", scope: "person", tab: "data" } as NonNullable<typeof dataSection.cards>[number]);
    }
    // COMP-07: the household's companion-tone switch sits in the Chat section for owners and admins, until a spec tag carries it.
    const chatSection = cached.areas.flatMap((area) => area.sections).find((section) => section.id === "chat" && section.cards);
    if (chatSection?.cards && !chatSection.cards.some((card) => card.group === "household.chat")) {
      chatSection.cards.push({ label: "Companion tone", group: "household.chat", scope: "household", min_role: "admin", tab: "personalization" } as NonNullable<typeof chatSection.cards>[number]);
    }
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
  return { role: actor.role as Role, band: speakerAgeBand(actor, new Date()), capabilities };
}

interface Gate { min_role?: Role; bands?: readonly Band[]; needs?: readonly string[] }

function allows(viewer: SettingsViewer, gate: Gate): boolean {
  if (gate.min_role && ROLE_LADDER.indexOf(viewer.role) > ROLE_LADDER.indexOf(gate.min_role)) return false;
  if (gate.bands && gate.bands.length > 0 && !gate.bands.includes(viewer.band)) return false;
  if (gate.needs && gate.needs.some((need) => !viewer.capabilities.has(need))) return false;
  return true;
}

export interface SettingPlace { area: string; section: string; card: string; tab?: string }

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
    }
  }
  return undefined;
}

export function settingHref(place: SettingPlace, key: string): string {
  return `/settings/${place.section}${place.tab ? `?tab=${encodeURIComponent(place.tab)}` : ""}#${key}`;
}
