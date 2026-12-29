import { i18n } from "@lingui/core";
import { isChildOrGuestRole } from "@/lib/audience";
import { SettingsRenderer } from "@/shell/pages/settings/SettingsRenderer";
import { Switch } from "@maipai/ui/src/dashboard/components/ui/switch";
import { ItemDescription } from "@maipai/ui/src/dashboard/components/ui/item";
import { usePinnedApps } from "@/shell/usePinnedApps";
import { Suspense, useMemo, type ComponentType, type ReactNode } from "react";
import { RouteFallback } from "@/shell/RouteFallback";
import { lazyNamed } from "@/shell/lazyNamed";
import { useQueryClient } from "@tanstack/react-query";
import { ProfileForm } from "@/apps/people/ProfileForm";
import { DevicesSection } from "@/apps/settings/DevicesSection";
import { AwaySessionsSection } from "@/apps/settings/AwaySessionsSection";
import { DraftTestCasesSection } from "@/apps/settings/DraftTestCasesSection";
import { WithoutAsking } from "@/apps/settings/WithoutAsking";
import { Link } from "react-router-dom";
import { StackConnectionsPage } from "@maipai/ui/src/stack/StackConnectionsPage";
import { StackNotificationsPage } from "@maipai/ui/src/stack/StackNotificationsPage";
import { createHomeConnectionsClient } from "@/lib/stackConnectionsClient";
import { createHomeRelayClient } from "@/lib/stackRelayClient";
import { getIcon } from "@maipai/ui/src/icons";
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { SignInSecretSection } from "@/apps/settings/SignInSecretSection";
import { TwoStepSignInSection } from "@/apps/settings/TwoStepSignInSection";
import { ChatSkillsSection } from "@/shell/pages/settings/ChatSkillsSection";
import { ChatShortcutsView } from "@/shell/pages/settings/ChatShortcutsView";
import { DeviceAppearanceControl } from "@/shell/pages/settings/DeviceAppearanceControl";
import { VoiceBrowserSection } from "@/apps/settings/VoiceBrowserSection";
import { VoiceManagerSection } from "@/apps/settings/VoiceManagerSection";
import { AiModelsPage } from "@/apps/settings/AiModelsPage";
import { AiAlwaysOnView } from "@/apps/settings/AiJobCardView";
import { withStackDown } from "@/apps/settings/stack/StackDown";
import { StackScreenStubs } from "@/apps/settings/stack/StackScreenStubs";
import type { Card as SpecCard } from "@maipai/ui/src/settings/settingsAudience";
import { PeopleAccess } from "@/apps/settings/PeopleAccess";
import { OwnMemories } from "@/apps/memory/PersonMemories";
import { HouseholdRobotsSection } from "@/apps/settings/HouseholdRobotsSection";
import { PlacesSection } from "@/apps/settings/PlacesSection";
import { AddRobotSection } from "@/apps/settings/AddRobotSection";
import { StackChanInstallDialog } from "@/apps/settings/StackChanInstallDialog";
import { RobotPasswordSection } from "@/apps/settings/RobotPasswordSection";
import { McpConnectorsSection } from "@/apps/settings/McpConnectorsSection";
import { RoutingStatsSection } from "@/apps/settings/RoutingStatsSection";
import { ReferenceLibrarySettings } from "@/apps/settings/ReferenceLibrarySettings";
import { MediaKidsView, MediaMusicView, MediaPicturesView, MediaStylesView, MediaVideosView } from "@/shell/pages/settings/MediaCardViews";
import { CommandsSection } from "@/apps/settings/CommandsSection";
import { CodingKeysSettings, CodingSetup } from "@/apps/settings/CodingSettings";
import { FeatureAccess } from "@/apps/settings/FeatureAccess";
import { AgentAccountsSettings } from "@/apps/settings/AgentAccounts";
// BUNDLE-SPLIT-01: the chart library loads only when this settings view opens.
const AgentUsageLazy = lazyNamed(() => import("@/apps/settings/AgentUsage"), "AgentUsageSettings");
const AgentUsageSettings: ComponentType<SettingsViewProps> = (props) => <Suspense fallback={<RouteFallback variant="settings" />}><AgentUsageLazy person={props.person} /></Suspense>;
import { ConnectedAccountsSettings } from "@/apps/settings/ConnectedAccounts";
import { HouseSettings } from "@/shell/pages/settings/HouseSettings";
import { AssistantKeysSettings } from "@/apps/settings/AssistantKeysSettings";
import { RoutinesView } from "@/shell/pages/settings/RoutinesView";
import { ComputersAdmin } from "@/apps/settings/ComputersAdmin";
import { AgentAdminStatus } from "@/apps/settings/AgentAdminStatus";
import { Card, CardContent, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { useTabItem } from "@/shell/tabIdentity";
import { useSearchParams, useLocation } from "react-router-dom";
import { useSettingsCapabilities } from "@/shell/pages/settings/useSettingsCapabilities";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import type { PersonRosterEntry, Roster } from "@/lib/api";
import { PodcastSkipSettingsPage } from "@/shell/pages/PodcastSkipSettingsPage";
import { StackAdminLink } from "@/apps/settings/StackAdminLink";
import { EngineLinkCredentialSection } from "@/apps/settings/EngineLinkCredentialSection";
import { HuggingFaceTokenSection } from "@/apps/settings/HuggingFaceTokenSection";

export interface SettingsViewProps {
  person: Roster;
  onPersonChange: () => void | Promise<void>;
  tab?: string;
  detailId?: string;
  /** The spec card that named this view (views that draw one card of a section read their group and words from it). */
  card?: SpecCard;
}

const ChevronRight = getIcon("chevron-right");

/** PIN and Password are detail pages of Profile (`/settings/account/profile/<kind>`), not tabs. */
const secretPages = () => [
  { id: "pin", label: i18n._({ id: "PIN", message: "PIN" }) },
  { id: "password", label: i18n._({ id: "Password", message: "Password" }) },
];
const devicesPage = () => ({ id: "devices", label: i18n._({ id: "Signed-in devices", message: "Signed-in devices" }) });

function AccountProfile({ person, onPersonChange, detailId }: SettingsViewProps) {
  const queryClient = useQueryClient();
  if (detailId === "pin" || detailId === "password") return <><Card><CardContent><SignInSecretSection key={detailId} kind={detailId} person={person} onPersonChange={onPersonChange} /></CardContent></Card></>;
  if (detailId === "devices") return <><AwaySessionsSection /><DevicesSection /></>;
  return (
    <>
      <Card>
        <CardHeader><CardTitle>{i18n._({ id: "Profile", message: "Profile" })}</CardTitle></CardHeader>
        <CardContent>
          <ProfileForm person={person} canEdit layout="page" onSaved={async (_saved: PersonRosterEntry) => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["people"] }), onPersonChange()]); }} />
        </CardContent>
      </Card>
      {isChildOrGuestRole(person.role) ? null : <Card>
        <CardHeader><CardTitle>{i18n._({ id: "Your assistant", message: "Your assistant" })}</CardTitle></CardHeader>
        <CardContent><SettingsRenderer scope="person" scopeValue={`person:${person.id}`} only={["person.persona"]} includeKeys={["persona.assistant_name"]} plainRows /></CardContent>
      </Card>}
      <Card>
        <CardHeader><CardTitle>{i18n._({ id: "Language", message: "Language" })}</CardTitle></CardHeader>
        <CardContent><SettingsRenderer scope="person" scopeValue={`person:${person.id}`} only={["person.profile"]} includeKeys={["person.locale"]} plainRows /></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{i18n._({ id: "PIN or password", message: "PIN or password" })}</CardTitle></CardHeader>
        <CardContent>
          <ItemGroup variant="card">
            {secretPages().map((page) => <Item key={page.id} size="setting" render={<Link to={`/settings/account/profile/${page.id}`} />}><ItemContent><ItemTitle>{page.label}</ItemTitle></ItemContent><ItemActions><ChevronRight aria-hidden className="size-4" /></ItemActions></Item>)}
          </ItemGroup>
        </CardContent>
      </Card>
      {(person.role === "owner" || person.role === "admin") ? <Card><CardHeader><CardTitle>{i18n._({ id: "Two-step sign-in", message: "Two-step sign-in" })}</CardTitle></CardHeader><CardContent><TwoStepSignInSection person={person} /></CardContent></Card> : null}
      <Card><CardContent><ItemGroup variant="card"><Item size="setting" render={<Link to={`/settings/account/profile/${devicesPage().id}`} />}><ItemContent><ItemTitle>{devicesPage().label}</ItemTitle></ItemContent><ItemActions><ChevronRight aria-hidden className="size-4" /></ItemActions></Item></ItemGroup></CardContent></Card>
    </>
  );
}
function AccountMemories({ person }: SettingsViewProps) {
  const location = useLocation();
  const ids = new URLSearchParams(location.search).get("ids");
  return <>
    <OwnMemories filterIds={ids ? new Set(ids.split(",")) : null} actorIsAdult={person.role === "adult"} />
  </>;
}

/** The view table: spec/settings/areas.json names each view, and this is
 * the one map from those ids to the components that draw them. */
function DeviceAppearanceSettings() { return <DeviceAppearanceControl />; }
function CodingPeople({ person }: SettingsViewProps) { return <FeatureAccess viewer={person} feature="code" />; }
function ChatSkillsSettings({ person }: SettingsViewProps) { return <ChatSkillsSection person={person} />; }
function ChatShortcutsSettings() { return <ChatShortcutsView />; }
function HomeAssistantKeysSettings({ person }: SettingsViewProps) { return <AssistantKeysSettings viewer={person} />; }
function HomeCommandsSettings({ person }: SettingsViewProps) { return <CommandsSection person={person} management />; }
function HomeVoiceCatalogSettings() { useTabItem(i18n._({ id: "Voices", message: "Voices" })); return <div className="flex min-w-0 flex-col gap-14"><VoiceManagerSection /><HuggingFaceTokenSection /></div>; }

// ADMIN-HOME-SETTINGS-01: the household admin sections that had no entry.
// Each is a trail view of its Home settings section (spec/settings/areas.json),
// so the area's min_role gate (admin) is the only one this layer needs; the
// hub still gates every call these make.
// STACK-MENU-SYNC-01: Settings, AI and media, AI and models: the AI and models page (the Stack's shared Models page; each feature's drives, tools and settings are tabs of its
// own sheet), then a stub for each Models screen the Stack has and Home has no page for yet (Modes). The engine link and the engines console moved to Maintain,
// and the hosted browser to Monitor (2026-12-02).
function HomeEngineAdminSettings({ person, tab }: SettingsViewProps) {
  return <>
    <AiModelsPage person={person} onPersonChange={() => undefined} tab={tab} />
    <StackScreenStubs tab="models" />
  </>;
}
// The user list, ready for the People section once the spec names this trail view (the report's commons order).
function HomeUsersAdminSettings({ person }: SettingsViewProps) { return <PeopleAccess person={person} />; }
const isHouseholdAdmin = (person: Roster) => person.role === "owner" || person.role === "admin";
/** Robots on and an owner or admin: the one gate of every robot page under Devices. */
function RobotsGate({ person, children }: { person: Roster; children: ReactNode }) {
  const { capabilities } = useSettingsCapabilities(person);
  return capabilities.includes("robots.enabled") && isHouseholdAdmin(person) ? <>{children}</> : null;
}
function HomeDevicesAdminSettings({ person, detailId, tab }: SettingsViewProps) {
  const { capabilities } = useSettingsCapabilities(person);
  const [params, setParams] = useSearchParams();
  const addOpen = params.get("addRobot") === "1";
  const setAddOpen = (open: boolean) => setParams((previous) => { const next = new URLSearchParams(previous); if (open) next.set("addRobot", "1"); else next.delete("addRobot"); return next; });
  if (!capabilities.includes("robots.enabled")) return null;
  if (detailId) return <HouseholdRobotsSection detailId={detailId} tab={tab} role={person.role} />;
  return <><HouseholdRobotsSection role={person.role} /><Dialog open={addOpen} onOpenChange={setAddOpen}><DialogContent scroll="viewport"><DialogHeader><DialogTitle>{i18n._({ id: "Add a robot", message: "Add a robot" })}</DialogTitle><DialogDescription>{i18n._({ id: "Pair a robot with this home.", message: "Pair a robot with this home." })}</DialogDescription></DialogHeader><AddRobotSection onClose={() => setAddOpen(false)} /><StackChanInstallDialog /></DialogContent></Dialog></>;
}
const HomePlacesSettings = ({ person }: SettingsViewProps) => <RobotsGate person={person}><PlacesSection /></RobotsGate>;
const HomeConnectorsSettings = ({ person }: SettingsViewProps) => <RobotsGate person={person}><McpConnectorsSection /></RobotsGate>;
const HomeRobotPasswordSettings = ({ person }: SettingsViewProps) => <RobotsGate person={person}><RobotPasswordSection /></RobotsGate>;
/** The Stack's own connection and notification screens, the pinned kit pages over Home's forwarders; the routes gate every call. */
function HomeStackConnections({ person }: SettingsViewProps) {
  const client = useMemo(() => createHomeConnectionsClient(), []);
  return isHouseholdAdmin(person) ? <StackConnectionsPage client={client} /> : null;
}
function HomeStackNotifications({ person }: SettingsViewProps) {
  const client = useMemo(() => createHomeRelayClient(["notifications"]), []);
  return isHouseholdAdmin(person) ? <StackNotificationsPage client={client} mode="home" /> : null;
}
function HomeRoutingStatsSettings() { return <><RoutingStatsSection /><DraftTestCasesSection /></>; }

export const SETTINGS_VIEWS: Record<string, ComponentType<SettingsViewProps>> = {
  "podcasts.skip": ({ person }) => <PodcastSkipSettingsPage person={person} embedded />,
  "account.profile": AccountProfile,
  "account.memories": AccountMemories,
  "account.coding_keys": CodingKeysSettings,
  "home.coding_setup": CodingSetup,
  "home.coding_people": CodingPeople,
  "account.agent_accounts": AgentAccountsSettings,
  "account.agent_usage": AgentUsageSettings,
  "account.connected_accounts": ConnectedAccountsSettings,
  "account.voice": AccountVoiceControls,
  "home.without_asking": WithoutAsking,
  "home.commands": HomeCommandsSettings,
  "home.voice_catalog": HomeVoiceCatalogSettings,
  "home.engine_admin": withStackDown(HomeEngineAdminSettings),
  "ai.glance": AiModelsPage,
  "ai.always_on": AiAlwaysOnView,
  "home.users_admin": HomeUsersAdminSettings,
  "home.devices_admin": HomeDevicesAdminSettings,
  "home.places_admin": HomePlacesSettings,
  "home.connectors_admin": HomeConnectorsSettings,
  "home.robot_password_admin": HomeRobotPasswordSettings,
  "home.stack_connections": withStackDown(HomeStackConnections),
  "home.stack_notifications": withStackDown(HomeStackNotifications),
  "home.routing_stats": HomeRoutingStatsSettings,
  "home.reference_library": ReferenceLibrarySettings,
  "home.house_admin": HouseSettings,
  "home.routines": RoutinesView,
  "home.computers_admin": ComputersAdmin,
  "home.agent_admin_status": AgentAdminStatus,
  // Pairing with the engine computer is Home's own credential, so it stays in Home beside the link to the Stack admin.
  "home.stack_admin_link": () => <div className="flex min-w-0 flex-col gap-14"><StackAdminLink /><EngineLinkCredentialSection /></div>,
  "home.media_pictures": MediaPicturesView,
  "home.media_videos": MediaVideosView,
  "home.media_music": MediaMusicView,
  "home.media_styles": withStackDown(MediaStylesView),
  "home.media_kids": MediaKidsView,
  "account.device_appearance": DeviceAppearanceSettings,
  "chat.skills": ChatSkillsSettings,
  "home.assistant_keys": HomeAssistantKeysSettings,
  "chat.shortcuts": ChatShortcutsSettings,
};

/** Settings > an app > Sidebar, view `app.pin:<route>`: the one switch that shows the app in the rail. */
function AppPinSettings({ person, to }: { person: SettingsViewProps["person"]; to: string }) {
  const { isPinned, togglePin, isLoading, isSaving } = usePinnedApps(person.id);
  return (
    <section aria-label={i18n._({ id: "Sidebar", message: "Sidebar" })} className="flex flex-col gap-3">
      <ItemGroup variant="card">
      <Item size="setting">
        <ItemContent>
          <ItemTitle>{i18n._({ id: "Show in the sidebar", message: "Show in the sidebar" })}</ItemTitle>
          <ItemDescription>{i18n._({ id: "Keep this app in the sidebar so it is one tap away.", message: "Keep this app in the sidebar so it is one tap away." })}</ItemDescription>
        </ItemContent>
        <ItemActions><Switch size="md" aria-label={i18n._({ id: "Show in the sidebar", message: "Show in the sidebar" })} checked={isPinned(to)} disabled={isLoading || isSaving} onCheckedChange={() => togglePin(to)} /></ItemActions>
      </Item>
      </ItemGroup>
    </section>
  );
}

export function SettingsView({ view, person, onPersonChange, tab, detailId, card }: SettingsViewProps & { view: string }) {
  if (view.startsWith("app.pin:")) return <AppPinSettings person={person} to={view.slice("app.pin:".length)} />;
  const View = SETTINGS_VIEWS[view];
  return View ? <View person={person} onPersonChange={onPersonChange} tab={tab} detailId={detailId} card={card} /> : null;
}

function AccountVoiceControls({ person }: SettingsViewProps) {
  useTabItem(i18n._({ id: "Voice", message: "Voice" }));
  return <VoiceBrowserSection person={person} />;
}
