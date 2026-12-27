import { i18n } from "@lingui/core";
import { areaText } from "@/lib/settingCopy";
import { useEffect, useMemo, type ReactNode } from "react";
import { useHeaderExtra } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderExtraContext";
import { PageHeaderTitle } from "@/shell/pageHeaderTitle";
import { NotFoundPage } from "@/shell/pages/NotFoundPage";
import { movedSettingsTarget } from "@/shell/pages/settings/settingsRedirects";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { Empty, EmptyDescription, EmptyHeader } from "@maipai/ui/src/dashboard/components/ui/empty";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { Progress } from "@maipai/ui/src/primitives/Progress";
import { SettingsShell } from "@maipai/ui/src/settings/SettingsShell";
import { SettingsRenderer } from "@maipai/ui/src/settings/SettingsRenderer";
import { searchSettings, type ScopedValues } from "@maipai/ui/src/settings/searchSettings";
import {
  areaAllows,
  audienceAllows,
  pageChain,
  resolveTab,
  firstVisibleSection,
  resolveHref,
  visibleGroups,
  visibleTabs,
  type Scope,
  type SettingsAreaDef,
  type SettingsViewer,
} from "@maipai/ui/src/settings/settingsAudience";
import { api, type DeviceInfo, type Roster } from "@/lib/api";
import "@/shell/pages/settings/settingsTokens.css";
import { settingsArea, settingsPath } from "@/shell/pages/settings/settingsAreas";
import { usePackageAreas } from "@/shell/pages/settings/packageAreas";
import { SettingsSectionContent, beforeSettingChange } from "@/shell/pages/settings/SettingsSectionContent";
import { SettingsView } from "@/shell/pages/settings/settingsViews";
import { CodingAdminSettings } from "@/apps/settings/CodingSettings";
import { AssistantKeysSettings } from "@/apps/settings/AssistantKeysSettings";
import { baseViewer, packageAreaKeySet, scopeValueFor, visibleRegistry } from "@/shell/pages/settings/settingsViewer";
import { isMinor } from "@/lib/audience";
import { useSettingsCapabilities } from "@/shell/pages/settings/useSettingsCapabilities";
import { confirmRouteLeave } from "@/shell/routeLeaveGuard";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";

/** The kit's `lg` breakpoint: from here the column and the content sit side
 * by side; below it the shell drills in (the column alone, then a section). */
const DESKTOP_MIN_WIDTH = 960;

/** `/settings/:area/:section?`: one settings area in the kit's one settings
 * shell (RULES S4). This page holds data only: the area from the spec, who is
 * looking, the registry, and which section is open; the shell and the
 * renderer draw everything. An area the viewer may not open replaces to
 * their own Settings page before any household request is made. */
export function SettingsAreaPage({ person, onPersonChange }: { person: Roster; onPersonChange: () => void | Promise<void> }) {
  useHeaderExtra(PageHeaderTitle);
  const { section: areaId, detailId: detailParam } = useParams();
  const [search] = useSearchParams();
  const location = useLocation();
  const { areas: packageAreas, ready } = usePackageAreas();
  const central = settingsArea("settings");
  const packageArea = packageAreas.find((candidate) => candidate.id === areaId);
  const homeArea = settingsArea(areaId);
  const area = !areaId || central?.sections.some((section) => section.id === areaId)
    ? central
    : homeArea ?? packageArea;
  // A package's area is known only once the app list has answered: wait for it, never bounce to Account first.
  // STACK-MENU-SYNC-01: an address that moved into Settings, Stack (the old AI and models section, the Styles tab of Media) goes to its new place.
  const movedTo = movedSettingsTarget(areaId, search.get("tab") ?? undefined, location.hash.length > 1 ? location.hash.slice(1) : undefined, search.get("device") ?? detailParam);
  if (movedTo) return <Navigate to={movedTo} replace />;
  // SETTINGS-RD-07: the Devices page is only rows, so the old add-a-robot address and a key's `#hash` go to the page that draws them.
  if (areaId === "devices" && !detailParam && search.has("addRobot")) return <Navigate to={`/settings/devices/robots${location.search}`} replace />;
  if (areaId === "devices" && !detailParam && location.hash.length > 1) return <Navigate to={`/settings/devices/${/^#(safety\.alarm\.|vision\.on_request)/.test(location.hash) ? "robot-alarm" : "robot-settings"}${location.search}${location.hash}`} replace />;
  if (!area && !ready) return <Progress mode="spinner" label={i18n._({ id: "Loading settings", message: "Loading settings" })} />;
  if (!area) return <Navigate to={settingsPath("account", undefined, undefined, "profile")} replace />;
  const routeViewer = { ...baseViewer(person), role: person.role === "owner" ? "admin" as const : person.role as SettingsViewer["role"] };
  // UNSEEN-01 (C10): a child or teen has no household settings to see; the address sends them to their own settings without a word.
  const keepsOut = isMinor(person);
  if (!areaAllows(area, routeViewer)) {
    if (keepsOut) return <Navigate to={settingsPath("account", undefined, undefined, "profile")} replace />;
    if (area.id === "settings" && area.sections.find((section) => section.id === areaId)?.scope === "household") return (
      <>
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{i18n._({ id: "An owner or admin sets this.", message: "An owner or admin sets this." })}</EmptyDescription>
          </EmptyHeader>
          <Button variant="link" nativeButton={false} role="link" render={<Link to={settingsPath("account", undefined, undefined, "profile")} />}>{i18n._({ id: "Open your settings", message: "Open your settings" })}</Button>
        </Empty>
      </>
    );
    return <Navigate to={settingsPath("account", undefined, undefined, "profile")} replace />;
  }
  const requestedSection = area.id === "settings" ? area.sections.find((section) => section.id === areaId) : undefined;
  if (requestedSection?.scope === "household" && keepsOut) return <Navigate to={settingsPath("account", undefined, undefined, "profile")} replace />;
  if (requestedSection?.scope === "household" && person.role !== "owner" && person.role !== "admin") return (
    <>
      <Empty>
        <EmptyHeader><EmptyDescription>{i18n._({ id: "An owner or admin sets this.", message: "An owner or admin sets this." })}</EmptyDescription></EmptyHeader>
        <Button variant="link" nativeButton={false} role="link" render={<Link to={settingsPath("account", undefined, undefined, "profile")} />}>{i18n._({ id: "Open your settings", message: "Open your settings" })}</Button>
      </Empty>
    </>
  );
  return <SettingsAreaBody key={area.id} area={area} packageAreas={packageAreas} person={person} onPersonChange={onPersonChange} packageArea={area.id !== "settings" && area.id !== "clock"} />;
}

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

function SettingsAreaBody({ area, packageAreas, person, onPersonChange, packageArea }: { area: SettingsAreaDef; packageAreas: readonly SettingsAreaDef[]; person: Roster; onPersonChange: () => void | Promise<void>; packageArea: boolean }) {
  const routeParams = useParams();
  const sectionId = packageArea ? routeParams.detailId : routeParams.section;
  const routeDetailId = packageArea ? undefined : routeParams.detailId;
  const subId = packageArea ? undefined : routeParams.subId;
  const pagePath = (id?: string, pageTab?: string) => packageArea && area.id !== "clock"
    ? `/settings/${area.id}${id ? `/${id}` : ""}`
    : settingsPath(id, pageTab);
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const desktop = useBreakpoint().atLeast(DESKTOP_MIN_WIDTH);
  const query = params.get("q") ?? "";
  const registryQuery = useQuery<SettingsKey[]>({ queryKey: ["settings-registry"], queryFn: () => api.settingsRegistry(), staleTime: Infinity });
  const robotQuery = useQuery<DeviceInfo[]>({ queryKey: ["robot-devices"], queryFn: () => api.robotDevices(), enabled: area.id === "settings" && sectionId === "devices" && Boolean(routeDetailId) });
  const { capabilities, ready } = useSettingsCapabilities(person, true);
  const viewer: SettingsViewer = useMemo(() => ({ ...baseViewer(person), capabilities }), [person, capabilities]);
  const packageKeys = registryQuery.data ? packageAreaKeySet(packageAreas, registryQuery.data) : undefined;
  const expertPage = area.id === "settings" && ((sectionId === "system" && ["network", "developer"].includes(routeDetailId ?? "")) || (sectionId === "privacy-memory" && routeDetailId === "advanced"));
  const registry = registryQuery.data
    ? visibleRegistry(registryQuery.data, viewer.band, expertPage ? registryQuery.data.filter((key) => key.level === "expert").filter((key) => sectionId === "privacy-memory" ? ["person.security", "household.ai_developer"].includes(key.lives_in) : ["household.network_port", "household.ai_developer", "media.budget"].includes(key.lives_in)).map((key) => key.key) : [], packageKeys)
    : undefined;

  const scopes = scopesOf(area, viewer);
  const valueQueries = useQueries({
    queries: scopes.map((scope) => ({
      queryKey: ["settings-values", scopeValueFor(scope, person.id)],
      queryFn: () => api.settingsValues(scopeValueFor(scope, person.id)),
      enabled: query.trim().length > 0,
    })),
  });

  const policyViewer: SettingsViewer = useMemo(() => ({ ...viewer, role: person.role === "owner" ? "admin" : viewer.role, capabilities: ready ? capabilities : [] }), [viewer, person.role, ready, capabilities]);
  const groups = registry ? visibleGroups(area, policyViewer, registry, "home") : [];
  const active = groups.flatMap((group) => group.sections).find((section) => section.id === sectionId);
  const activePage = area.id === "settings" ? active?.pages?.find((page) => page.id === routeDetailId) : undefined;
  // A page of a section (`/settings/<section>/<page>`) is not a detail id.
  const detailId = packageArea || activePage ? undefined : routeDetailId;
  const sectionDefinition = area.sections.find((section) => section.id === sectionId);
  const tabs = useMemo(() => active ? (detailId && active.detail ? active.detail.tabs ?? [] : activePage ? [] : visibleTabs(active, policyViewer)) : [], [active, detailId, activePage, policyViewer]);
  const tab = resolveTab(tabs, params.get("tab") ?? undefined);
  const currentTab = params.get("tab") ?? tab;
  const first = registry ? firstVisibleSection(area, policyViewer, registry, "home") : undefined;

  useEffect(() => {
    if (!ready || !active || !params.has("tab") || !tab || params.get("tab") === tab) return;
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (tab === tabs[0]?.id) next.delete("tab");
      else next.set("tab", tab);
      return next;
    }, { replace: true });
  }, [active, params, ready, setParams, tab, tabs]);

  useEffect(() => {
    if (!query) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setParams((current) => { const next = new URLSearchParams(current); next.delete("q"); return next; }, { replace: true }); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [query, setParams]);

  if (!registry || !ready) return <Progress mode="spinner" label={i18n._({ id: "Loading settings", message: "Loading settings" })} />;

  // No section named: a desktop opens the first one; a phone shows the column.
  if (!sectionId && desktop && first) return <Navigate to={pagePath(first.id)} replace />;
  // A section that is hidden, unknown or has no content here: the response never says it exists.
  if (sectionId && !active && !(sectionDefinition && sectionDefinition.needs && !ready)) {
    // AUDIT-UI-01: nothing to open here is a page that does not exist, never an empty shell.
    if (area.id === "settings" && !first) return <NotFoundPage />;
    return <Navigate to={desktop && first ? pagePath(first.id) : settingsPath("account", undefined, undefined, "profile")} replace />;
  }
  if (detailId && !active?.detail) return <Navigate to={settingsPath(active?.id)} replace />;
  // A page that opens from another page is only as reachable as every step above it.
  const chain = activePage && active ? pageChain(active, activePage.id) : [];
  const parentPage = chain.at(-2);
  if (activePage && !chain.every((step) => audienceAllows(policyViewer, step))) return <Navigate to={settingsPath(active?.id)} replace />;
  if (active?.detail && params.has("device") && !detailId) {
    const next = new URLSearchParams(params);
    const legacyId = next.get("device");
    next.delete("device");
    const detailPath = settingsPath(active.id, undefined, undefined, legacyId ?? undefined);
    return <Navigate to={`${detailPath}${next.size ? `?${next}` : ""}${location.hash}`} replace />;
  }
  // A third segment names a page under a page: a robot's, or Profile's. Anything else goes back up.
  const subPages = detailId && active?.id === "devices"
    ? [{ id: "overview", label: areaText("Overview") }, { id: "behavior", label: areaText("Behavior") }, { id: "access", label: areaText("Access") }]
    : active?.id === "account" && activePage?.id === "profile"
      ? [{ id: "pin", label: i18n._({ id: "PIN", message: "PIN" }) }, { id: "password", label: i18n._({ id: "Password", message: "Password" }) }, { id: "devices", label: i18n._({ id: "Signed-in devices", message: "Signed-in devices" }) }]
      : [];
  const subPage = subPages.find((page) => page.id === subId);
  if (subId && !subPage) return <Navigate to={settingsPath(active?.id, undefined, undefined, routeDetailId)} replace />;
  // An arrow row asked for directly (`/settings/chat/voice`) goes where it points.
  if (active?.kind === "link") return <Navigate to={resolveHref(active.href ?? settingsPath("account", undefined, undefined, "profile"), viewer)} replace />;
  if (!sectionId && !desktop && !first && area.id !== "settings") return <Navigate to={settingsPath("account", undefined, undefined, "profile")} replace />;

  const focusKey = location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : undefined;
  const values: ScopedValues = {};
  scopes.forEach((scope, index) => { const data = valueQueries[index]?.data; if (data) values[scope] = data; });

  let content: ReactNode = null;
  if (query.trim()) {
    // The kit searches a section's own cards, so the cards of each page this viewer may open are searched with them.
    const searchable: SettingsAreaDef = { ...area, sections: area.sections.map((section) => ({ ...section, cards: [...(section.cards ?? []), ...(section.pages ?? []).filter((page) => audienceAllows(policyViewer, page)).flatMap((page) => page.cards ?? [])] })) };
    const results = searchSettings(searchable, registry, values, viewer, query, { honouredBy: "home" });
    const byCrumb = new Map<string, typeof results>();
    for (const result of results) byCrumb.set(result.breadcrumb, [...(byCrumb.get(result.breadcrumb) ?? []), result]);
    content = results.length === 0
      ? (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{i18n._({ id: "No settings match that search.", message: "No settings match that search." })}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )
      : (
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
  } else if (active) {
    content = activePage
      // Coding access draws its own admin cards, and the assistant keys sit with it.
      ? area.id === "settings" && active.id === "ai-media" && activePage.id === "coding"
        ? <CodingAdminSettings />
      // The assistant keys sit with who and what may reach Coding.
      : area.id === "settings" && active.id === "ai-media" && activePage.id === "coding-access"
        ? <><SettingsSectionContent section={{ ...active, cards: activePage.cards, view: undefined, lead_view: undefined, trail_view: undefined, kind: "keys" }} viewer={policyViewer} registry={registry} packageKeys={packageKeys} person={person} onPersonChange={onPersonChange} focusKey={focusKey} tab={activePage.id} /><AssistantKeysSettings viewer={person} /></>
        : <>{activePage.view ? <SettingsView view={activePage.view} person={person} onPersonChange={onPersonChange} detailId={subPage?.id} /> : null}{activePage.cards?.length || activePage.id === "memories" ? <SettingsSectionContent section={{ ...active, cards: activePage.cards, view: undefined, lead_view: undefined, trail_view: undefined, kind: "keys" }} viewer={policyViewer} registry={registry} packageKeys={packageKeys} person={person} onPersonChange={onPersonChange} focusKey={focusKey} tab={activePage.id} /> : null}</>
      : detailId && active.detail
      ? <SettingsView view={active.detail.view} person={person} onPersonChange={onPersonChange} tab={subPage?.id === "behavior" ? "behaviour" : subPage?.id} detailId={detailId} />
      : area.id === "podcasts" && active.id === "skip"
      ? <SettingsView view="podcasts.skip" person={person} onPersonChange={onPersonChange} />
      : area.id === "podcasts" && active.id === "directory"
      ? <SettingsRenderer scope="household" scopeValue="household" honouredBy="home" only={["household.media_online"]} includeKeys={["podcasts.directory.enabled", "podcasts.directory.teens"]} titleOverrides={{ "household.media_online": "Finding shows" }} />
      : active.kind === "view"
      ? <>{(active.tabs?.find((item) => item.id === currentTab)?.view ?? active.view) ? <SettingsView view={(active.tabs?.find((item) => item.id === currentTab)?.view ?? active.view)!} person={person} onPersonChange={onPersonChange} tab={currentTab} /> : null}</>
      : <SettingsSectionContent section={active} viewer={policyViewer} registry={registry} packageKeys={packageKeys} person={person} onPersonChange={onPersonChange} focusKey={focusKey} tab={currentTab} />;
  }

  const detailName = area.id === "settings" && active?.id === "devices" && detailId && !activePage
    ? robotQuery.data?.find((device) => device.id === detailId)?.name ?? active.label
    : undefined;

  return (
    <SettingsShell
      layout={desktop ? "docked" : "default"}
      labels={{ columnTitle: "Settings" }}
      trail={activePage ? [{ label: active?.label ?? area.title, href: pagePath(active?.id ?? "") }, ...chain.slice(0, -1).map((step) => ({ label: step.label, href: settingsPath(active?.id, undefined, undefined, step.id) })), { label: activePage.label, ...(subPage ? { href: settingsPath(active?.id, undefined, undefined, activePage.id) } : {}) }, ...(subPage ? [{ label: subPage.label }] : [])] : detailId ? [{ label: active?.label ?? area.title, href: pagePath(active?.id ?? "", tab) }, { label: detailName ?? active?.label ?? detailId, ...(subPage ? { href: settingsPath(active?.id, undefined, undefined, detailId) } : {}) }, ...(subPage ? [{ label: subPage.label }] : [])] : undefined}
      contentAs="section"
      area={area}
      viewer={viewer}
      registry={registry}
      honouredBy="home"
      activeSection={active?.id}
      activePage={activePage?.id}
      onOpenPage={(id) => { if (confirmRouteLeave()) navigate(`${pagePath(active?.id)}${active?.id ? `/${encodeURIComponent(id)}` : ""}`); }}
      tabs={tabs}
      tab={tab}
      onTabChange={(id) => { if (confirmRouteLeave()) setParams((current) => { const next = new URLSearchParams(current); if (id === tabs[0]?.id) next.delete("tab"); else next.set("tab", id); return next; }); }}
      sectionHref={(id) => packageArea && area.id !== "clock" ? `/settings/${area.id}/${id}` : settingsPath(id)}
      onNavigate={(to) => { if (confirmRouteLeave()) navigate(to.kind === "link" ? to.href : pagePath(to.sectionId)); }}
      searchQuery={query}
      onSearchChange={(next) => setParams((current) => { const updated = new URLSearchParams(current); if (next) updated.set("q", next); else updated.delete("q"); return updated; }, { replace: true })}
      onBack={() => { if (confirmRouteLeave()) navigate(packageArea ? `/settings/${area.id}` : subPage ? settingsPath(active?.id, undefined, undefined, routeDetailId) : parentPage ? settingsPath(active?.id, undefined, undefined, parentPage.id) : settingsPath(activePage || detailId ? active?.id : undefined)); }}
    >
      {active?.scope === "household" && !detailId ? <p className="mb-4 text-supporting text-muted-foreground">{i18n._({ id: "Applies to everyone at home", message: "Applies to everyone at home" })}</p> : null}
      {content}
    </SettingsShell>
  );
}
