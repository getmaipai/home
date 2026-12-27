import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import type { AreasFile, AreaCard, AreaSection, SettingsArea } from "@maipai/spec/settings/areas-check.js";

export interface SettingsPageBreak { id: string; rule: "unplaced" | "row-cap" | "duplicate-label" | "raw-token"; detail: string }
interface PageKey extends Pick<SettingsKey, "key" | "scope" | "level" | "lives_in" | "label" | "help" | "copy"> { options?: string[] }

const ignoredGroup = (group: string) => group.endsWith("_old") || group.endsWith("_retired");
const rawToken = /\b[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*\b/g;
const containsRawToken = (text: string, known: Set<string>) => {
  for (const match of text.matchAll(rawToken)) {
    const token = match[0];
    if (token === "e.g." || /\.[a-z]{2,}$/.test(token) && !known.has(token) && !token.includes("_")) continue;
    if (known.has(token)) return token;
  }
  return undefined;
};

/** Build deterministic, stable violations for visible settings page units. */
export function checkSettingsPages(file: AreasFile, registry: PageKey[]): SettingsPageBreak[] {
  const breaks: SettingsPageBreak[] = [];
  const notPlaced = new Set(file.not_placed.map((entry) => `${entry.scope}:${entry.group}`));
  const areas = file.areas as SettingsArea[];
  const sections = areas.flatMap((area) => area.sections.map((section) => ({ area, section: section as AreaSection })));
  const cards = sections.flatMap(({ area, section }) => [
    ...(section.cards ?? []).map((card) => ({ card, unit: card.tab ? `${section.id}/tab:${card.tab}` : `${section.id}` })),
    ...((section as AreaSection & { pages?: { id: string; cards?: AreaCard[] }[] }).pages ?? []).flatMap((page) => (page.cards ?? []).map((card: AreaCard) => ({ card, unit: `${section.id}/page:${page.id}` }))),
  ].flatMap(({ card, unit }) => {
    const groups = card.groups ?? (card.group ? [card.group] : []);
    return groups.map((group: string) => ({ area, card: card as AreaCard, unit, group }));
  }));
  // A link to another page and a page under this one are rows too.
  const linkRows = new Map<string, number>();
  const addLinks = (id: string, count: number) => linkRows.set(id, (linkRows.get(id) ?? 0) + count);
  for (const { area, section } of sections) {
    for (const card of (section.cards ?? []) as AreaCard[]) addLinks(`${area.id}/${section.id}${card.tab ? `/tab:${card.tab}` : ""}`, card.links?.length ?? 0);
    for (const page of section.pages ?? []) {
      // A page drawn by its own view (AI and models) lays its links out itself; its rows are not countable here.
      const parent = section.pages?.find((candidate) => candidate.id === page.parent) as { view?: string } | undefined;
      if (!parent?.view) addLinks(page.parent ? `${area.id}/${section.id}/page:${page.parent}` : `${area.id}/${section.id}`, 1);
      if (!(page as { view?: string }).view) for (const card of (page.cards ?? []) as AreaCard[]) addLinks(`${area.id}/${section.id}/page:${page.id}`, card.links?.length ?? 0);
    }
  }
  const active = registry.filter((key) => key.level !== "expert" && !ignoredGroup(key.lives_in));
  const unplacedGroups = new Set<string>();
  for (const key of active) {
    if (["household", "person"].includes(key.scope) && !cards.some((entry) => entry.card.scope === key.scope && entry.group === key.lives_in) && !notPlaced.has(`${key.scope}:${key.lives_in}`)) {
      unplacedGroups.add(`${key.scope}:${key.lives_in}`);
    }
  }
  for (const group of unplacedGroups) breaks.push({ id: `unplaced:${group}`, rule: "unplaced", detail: group });

  const known = new Set(registry.map((key) => key.key));
  const units = new Map<string, PageKey[]>();
  for (const { area, unit, card, group } of cards) {
    const id = `${area.id}/${unit}`;
    const matched = active.filter((key) => key.scope === card.scope && key.lives_in === group && (!card.levels || card.levels.includes(key.level as never)));
    units.set(id, [...(units.get(id) ?? []), ...matched]);
  }
  // A view card that draws several groups shows one row per group (its job tiles), not one per key.
  const merged = new Map<string, number>();
  for (const { area, unit, card, group } of cards) {
    if (!card.view || !card.groups) continue;
    const count = active.filter((key) => key.scope === card.scope && key.lives_in === group).length;
    merged.set(`${area.id}/${unit}`, (merged.get(`${area.id}/${unit}`) ?? 0) + Math.max(0, count - 1));
  }
  for (const [id, count] of linkRows) if (!units.has(id) && count > 10) breaks.push({ id: `row-cap:${id}`, rule: "row-cap", detail: `${id} has ${count} setting rows` });
  for (const [id, keys] of units) {
    const rows = keys.length - (merged.get(id) ?? 0) + (linkRows.get(id) ?? 0);
    if (rows > 10) breaks.push({ id: `row-cap:${id}`, rule: "row-cap", detail: `${id} has ${rows} setting rows` });
    const labels = new Map<string, string>();
    for (const key of keys) {
      const normalized = key.label.trim().toLocaleLowerCase();
      if (labels.has(normalized)) breaks.push({ id: `duplicate-label:${id}:${normalized}`, rule: "duplicate-label", detail: `${id}: ${labels.get(normalized)} and ${key.key}` });
      else labels.set(normalized, key.key);
    }
  }
  for (const key of active) {
    const strings = (value: unknown): string[] => typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
    const texts = [key.label, key.help ?? "", ...(key.options ?? []), ...strings(key.copy)];
    for (const text of texts) {
      const token = containsRawToken(text, known);
      if (token) breaks.push({ id: `raw-token:${key.key}:${token}`, rule: "raw-token", detail: `${key.key} contains ${token}` });
    }
  }
  return breaks.sort((a, b) => a.id.localeCompare(b.id));
}
