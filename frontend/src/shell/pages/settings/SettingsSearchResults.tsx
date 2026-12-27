import type { ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { SettingsRenderer } from "@maipai/ui/src/settings/SettingsRenderer";
import { searchSettings, type ScopedValues } from "@maipai/ui/src/settings/searchSettings";
import { audienceAllows, type Scope, type SettingsAreaDef, type SettingsViewer } from "@maipai/ui/src/settings/settingsAudience";
import { api, type Roster } from "@/lib/api";
import { scopeValueFor } from "@/shell/pages/settings/settingsViewer";
import { beforeSettingChange } from "@/shell/pages/settings/SettingsSectionContent";

function scopesOf(area: SettingsAreaDef, viewer: SettingsViewer): Scope[] {
  const scopes = new Set<Scope>();
  for (const section of area.sections) {
    for (const card of section.cards ?? []) if (card.scope) scopes.add(card.scope);
    for (const page of section.pages ?? []) for (const card of page.cards ?? []) if (card.scope) scopes.add(card.scope);
  }
  // An adult may only load the household scope from an admin-visible page.
  if (viewer.role !== "owner" && viewer.role !== "admin") scopes.delete("household");
  return [...scopes];
}

/** The settings of one area that match the search, drawn where they are found. The area pages and the settings home share it. */
export function SettingsSearchResults({ area, person, registry, viewer, policyViewer, query, noMatch }: {
  area: SettingsAreaDef;
  person: Roster;
  registry: readonly SettingsKey[];
  viewer: SettingsViewer;
  policyViewer: SettingsViewer;
  query: string;
  /** What to draw when nothing matches; the settings home has its own rows to count first. */
  noMatch: ReactNode;
}) {
  const scopes = scopesOf(area, viewer);
  const valueQueries = useQueries({
    queries: scopes.map((scope) => ({ queryKey: ["settings-values", scopeValueFor(scope, person.id)], queryFn: () => api.settingsValues(scopeValueFor(scope, person.id)) })),
  });
  const values: ScopedValues = {};
  scopes.forEach((scope, index) => { const data = valueQueries[index]?.data; if (data) values[scope] = data; });
  // The kit searches a section's own cards, so the cards of each page this viewer may open are searched with them.
  const searchable: SettingsAreaDef = { ...area, sections: area.sections.map((section) => ({ ...section, cards: [...(section.cards ?? []), ...(section.pages ?? []).filter((page) => audienceAllows(policyViewer, page)).flatMap((page) => page.cards ?? [])] })) };
  const results = searchSettings(searchable, registry, values, viewer, query, { honouredBy: "home" });
  if (results.length === 0) {
    if (valueQueries.some((value) => value.isLoading)) return null;
    return noMatch;
  }
  const byCrumb = new Map<string, typeof results>();
  for (const result of results) byCrumb.set(result.breadcrumb, [...(byCrumb.get(result.breadcrumb) ?? []), result]);
  return (
    <div className="flex min-w-0 flex-col gap-14">
      {[...byCrumb.entries()].map(([crumb, rows]) => {
        const def = rows[0]!.setting.def;
        return (
          <SettingsRenderer
            key={`${crumb}:${def.scope}:${def.lives_in}`}
            scope={def.scope}
            scopeValue={scopeValueFor(def.scope, person.id)}
            honouredBy="home"
            only={[def.lives_in]}
            includeKeys={rows.map((row) => row.setting.def.key)}
            titleOverrides={{ [def.lives_in]: crumb }}
            beforeChange={beforeSettingChange}
          />
        );
      })}
    </div>
  );
}
