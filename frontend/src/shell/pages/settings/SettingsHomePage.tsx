import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { Badge } from "@maipai/ui/src/dashboard/components/ui/badge";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button"
import { SettingsShell } from "@maipai/ui/src/settings/SettingsShell";
import { sectionVisible, type SettingsAreaDef, type SettingsViewer } from "@maipai/ui/src/settings/settingsAudience";
import { getIcon } from "@maipai/ui/src/icons";
import { api, isOwnerOrAdminRole, type Roster } from "@/lib/api";
import { PageHeaderTitle } from "@/shell/pageHeaderTitle";
import { useHeaderExtra } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderExtraContext";
import { settingsPath } from "@/shell/pages/settings/settingsAreas";
import { baseViewer, packageAreaKeySet, visibleRegistry } from "@/shell/pages/settings/settingsViewer";
import { usePackageAreas } from "@/shell/pages/settings/packageAreas";
import { useSettingsCapabilities } from "@/shell/pages/settings/useSettingsCapabilities";
import { SettingsSearchResults } from "@/shell/pages/settings/SettingsSearchResults";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { Empty, EmptyDescription, EmptyHeader } from "@maipai/ui/src/dashboard/components/ui/empty";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { settingsArea } from "@/shell/pages/settings/settingsAreas";
import { Fragment, useEffect, useState } from "react";
import { RouteFallback } from "@/shell/RouteFallback";
import { Skeleton } from "@maipai/ui/src/ui/skeleton";
import { readSettingsLayout, rememberSettingsLayout } from "@/shell/pages/settings/settingsLayoutMemory";
import { formatDate } from "@/lib/format";
import { meetsMinRole } from "@/apps/people/roles";
import { PageHeading } from "@/shell/PageHeading";
import { isAttentionSnoozed, SNOOZABLE_ATTENTION_IDS, snoozeAttention } from "@/shell/pages/settings/attentionSnooze";

/** The attention summary names the things it checks (backups, repairs, search...); each is shown on the menu row that holds it. */
const ATTENTION_ROWS: Record<string, readonly string[]> = { system: ["advanced", "backups"], "ai-media": ["ai", "search"], devices: ["apps"] };

const emptyArea: SettingsAreaDef = { id: "settings", title: "Settings", audience: { min_role: "child" }, groups: [], sections: [] };

/** How long a phone waits for the warnings before it draws the menu without them. */
const PHONE_HOLD_MS = 400;

export function SettingsHomePage({ person }: { person: Roster }) {
  useHeaderExtra(PageHeaderTitle);
  const navigate = useNavigate();
  const breakpoint = useBreakpoint();
  const phone = breakpoint.under(720);
  // The shell hides its content pane below the kit's `lg` (1024 px) here, so the warnings move into the menu column.
  const belowLg = breakpoint.under(1024);
  const [query, setQuery] = useState("");
  const [showAllAttention, setShowAllAttention] = useState(false);
  const [, setSnoozeTick] = useState(0);
  const attention = useQuery({ queryKey: ["settings-attention"], queryFn: api.settingsAttention, staleTime: 30_000 });
  // CODE-REVAMP-E: the Accounts and Usage links need the person's coding access; a child or teen never asks, so they never see the links.
  const codingAccess = useQuery({ queryKey: ["coding-access", person.id], queryFn: api.codingAccess, enabled: meetsMinRole(person.role, "adult") });
  // UI-SPEED-03: what this page looked like last time (layout facts only). While Home answers, the page keeps that much room, so the
  // warnings and the capability-gated links do not arrive late and push the menu groups down (they jumped 224 px).
  const [remembered] = useState(() => readSettingsLayout(person.id));
  const codingPending = codingAccess.isLoading && codingAccess.fetchStatus !== "idle";
  const codingCapabilities = codingPending
    ? (remembered?.capabilities ?? []).filter((id) => id === "coding.allowed_for_me" || id === "coding.accounts")
    : [...(codingAccess.data?.allowed === true ? ["coding.allowed_for_me"] : []), ...(codingAccess.data?.accounts === true ? ["coding.accounts"] : [])];
  const viewer: SettingsViewer = { ...baseViewer(person), role: person.role === "owner" ? "admin" : person.role, capabilities: codingCapabilities };
  const area = settingsArea("settings") ?? emptyArea;
  // The search looks inside the pages too, so it needs what the area pages load; nothing is asked for until someone types.
  const searching = query.trim().length > 0;
  const registryQuery = useQuery<SettingsKey[]>({ queryKey: ["settings-registry"], queryFn: () => api.settingsRegistry(), staleTime: Infinity, enabled: searching });
  const { areas: packageAreas } = usePackageAreas();
  const { capabilities, ready } = useSettingsCapabilities(person, meetsMinRole(person.role, "adult"));
  const searchViewer: SettingsViewer = { ...baseViewer(person), capabilities };
  const policyViewer: SettingsViewer = { ...searchViewer, role: person.role === "owner" ? "admin" : searchViewer.role, capabilities: ready ? capabilities : [] };
  const registry = searching && registryQuery.data ? visibleRegistry(registryQuery.data, searchViewer.band, [], packageAreaKeySet(packageAreas, registryQuery.data)) : undefined;
  const visibleSections = area.sections.filter((section) => sectionVisible(section, viewer));
  const shownGroups: Array<[string, typeof visibleSections]> = area.groups.map((group) => [
    group.label,
    group.sections.map((id) => visibleSections.find((section) => section.id === id)).filter((section) => section && section.label.toLocaleLowerCase().includes(query.toLocaleLowerCase())),
  ] as [string, typeof visibleSections]).filter(([, sections]) => sections.length && (isOwnerOrAdminRole(person.role) || sections.some((section) => section.scope !== "household" && section.min_role !== "admin")));
  const rows = attention.data?.areas ?? {};
  const summary = attention.data;
  const attentionItems = (summary?.items ?? []).filter((item) => !isAttentionSnoozed(item.id));
  const visibleAttentionItems = showAllAttention ? attentionItems : attentionItems.slice(0, 3);
  const hiddenAttentionCount = attentionItems.length - visibleAttentionItems.length;
  const attentionPending = attention.isLoading;
  // A first visit has nothing to go by: the overview waits for the warnings (one short read), then draws once, in its final place.
  // On a phone the warnings sit above the menu in the same column. A menu drawn before they are known was pushed down when they came
  // (layout shift 0.33), so the column waits for them, for at most PHONE_HOLD_MS; a slow answer never keeps the menu away.
  const [phoneHoldExpired, setPhoneHoldExpired] = useState(false);
  useEffect(() => { const timer = window.setTimeout(() => setPhoneHoldExpired(true), PHONE_HOLD_MS); return () => window.clearTimeout(timer); }, []);
  const holdPhone = belowLg && !searching && attention.isLoading && !phoneHoldExpired;
  const holdOverview = !searching && !remembered?.attention && (attentionPending || codingPending);
  const placeholderRows = attentionPending ? Math.max(1, Math.min(3, remembered?.attention?.count ?? 1)) : 0;
  const describedBefore = new Set(attentionPending ? remembered?.attention?.described ?? [] : []);
  const describedNow = visibleSections.filter((section) => [section.id, ...(ATTENTION_ROWS[section.id] ?? [])].flatMap((id) => rows[id] ?? []).some((row) => row.summary)).map((section) => section.id);
  const describedKey = describedNow.join(",");
  const shownAttention = Math.min(3, attentionItems.length);
  const settled = attention.isSuccess && !codingPending;
  useEffect(() => {
    if (!settled) return;
    rememberSettingsLayout(person.id, { attention: { count: shownAttention, described: describedKey ? describedKey.split(",") : [] } });
  }, [settled, person.id, shownAttention, describedKey]);
  const attentionList = (
    <section aria-labelledby="settings-attention" className="flex flex-col gap-2">
      <PageHeading level={2}>{i18n._({ id: "Needs attention · {count}", message: "Needs attention · {count}", values: { count: attentionItems.length } })}</PageHeading>
      <ItemGroup variant="card">
        {attentionPending ? Array.from({ length: placeholderRows }, (_, index) => <Fragment key={index}>
          {index > 0 ? <ItemSeparator variant="inset" /> : null}
          <Item size="setting" data-slot="attention-placeholder" aria-hidden="true"><ItemContent><ItemTitle>{"\u00a0"}</ItemTitle><ItemDescription>{"\u00a0"}</ItemDescription></ItemContent></Item>
        </Fragment>) : attentionItems.length === 0
          ? <Item size="setting"><ItemContent><ItemTitle>{i18n._({ id: "Everything is fine.", message: "Everything is fine." })}</ItemTitle><ItemDescription>{i18n._({ id: "Checked just now.", message: "Checked just now." })}</ItemDescription></ItemContent></Item>
          : visibleAttentionItems.map((item, index) => <Fragment key={item.id}>
            {index > 0 ? <ItemSeparator variant="inset" /> : null}
            <Item size="setting">
              <ItemContent>
                <ItemTitle>{item.title}</ItemTitle>
                <ItemDescription clamp={false}>{item.since ? `${item.line} · ${i18n._({ id: "Since {date}", message: "Since {date}", values: { date: formatDate(item.since, { month: "short", day: "numeric" }) } })}` : item.line}</ItemDescription>
              </ItemContent>
              <ItemActions>
                {SNOOZABLE_ATTENTION_IDS.has(item.id) ? <Button variant="ghost" size="row" onClick={() => { snoozeAttention(item.id); setSnoozeTick((tick) => tick + 1); }}>{i18n._({ id: "Hide for a day", message: "Hide for a day" })}</Button> : null}
                <Button variant="outline" size="row" onClick={() => navigate(item.action.href)}>{item.action.label}</Button>
              </ItemActions>
            </Item>
          </Fragment>)}
      </ItemGroup>
      {hiddenAttentionCount > 0 || showAllAttention ? <Button variant="link" size="row" onClick={() => setShowAllAttention((shown) => !shown)}>{showAllAttention
        ? i18n._({ id: "Show fewer", message: "Show fewer" })
        : i18n._({ id: "Show {n} more", message: "Show {n} more", values: { n: hiddenAttentionCount } })}</Button> : null}
    </section>
  );
  if (holdPhone) return <div data-slot="settings-phone-hold"><RouteFallback variant="settings" /></div>;
  return <SettingsShell
    phoneLead={belowLg && !searching ? attentionList : undefined}
    layout={phone ? "default" : "docked"}
    area={{ ...area, title: i18n._({ id: "Overview", message: "Overview" }) }}
    viewer={viewer}
    labels={{ columnTitle: i18n._({ id: "Settings", message: "Settings" }), search: i18n._({ id: "Find a setting", message: "Find a setting" }) }}
    activeSection={undefined}
    sectionHref={(id) => settingsPath(id)}
    searchQuery={query}
    onSearchChange={setQuery}
    onNavigate={(to) => navigate(to.href)}
  >
    {holdOverview ? <div data-slot="settings-overview-loading" role="status" aria-label={i18n._({ id: "Loading settings", message: "Loading settings" })} className="flex flex-col gap-6">
      <div className="w-1/3"><Skeleton shape="line" /></div>
      {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} shape="row" />)}
    </div> : <div className="flex flex-col gap-6">
      {searching ? null : <header><p className="text-supporting text-muted-foreground">{isOwnerOrAdminRole(person.role) ? i18n._({ id: "{name}, {role} · checked just now", message: "{name}, {role} · checked just now", values: { name: person.display_name, role: person.role } }) : i18n._({ id: "{name} · checked just now", message: "{name} · checked just now", values: { name: person.display_name } })}</p></header>}
      {searching || belowLg ? null : attentionList}
      {shownGroups.map(([title, sections]) => sections.length ? <section key={title} className="flex flex-col gap-2"><PageHeading level={2}>{title}</PageHeading><ItemGroup variant="card" role="list" aria-label={title}>
        {sections.map((section, index) => {
          const states = [section.id, ...(ATTENTION_ROWS[section.id] ?? [])].flatMap((id) => rows[id] ?? []);
          const state = states.find((row) => row.state !== "ok") ?? states[0];
          const Icon = getIcon(section.icon ?? "settings");
          return <Fragment key={section.id}><Item size="setting" variant="default" render={<Link to={settingsPath(section.id)} aria-label={section.label} />}>
            <ItemMedia variant="icon"><Icon aria-hidden="true" /></ItemMedia>
            <ItemContent><ItemTitle>{section.label}</ItemTitle>{state?.summary ? <ItemDescription>{state.summary}</ItemDescription> : describedBefore.has(section.id) ? <ItemDescription data-slot="summary-placeholder" aria-hidden="true">{"\u00a0"}</ItemDescription> : null}</ItemContent>
            {state && state.state !== "ok" ? <Badge variant="outline" tone="warning" aria-label={state.state}><span aria-hidden="true" className="size-2 rounded-full bg-current" /></Badge> : null}
          </Item>{index < sections.length - 1 ? <ItemSeparator variant="inset" /> : null}</Fragment>;
        })}
      </ItemGroup></section> : null)}
      {registry && ready ? <SettingsSearchResults area={area} person={person} registry={registry} viewer={searchViewer} policyViewer={policyViewer} query={query}
        noMatch={shownGroups.length ? null : <Empty><EmptyHeader><EmptyDescription>{i18n._({ id: "No settings match that search.", message: "No settings match that search." })}</EmptyDescription></EmptyHeader></Empty>} /> : null}
    </div>}
  </SettingsShell>;
}


