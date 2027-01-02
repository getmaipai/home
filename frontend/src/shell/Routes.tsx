import { i18n } from "@lingui/core";
import { isAdultBand, isAdultRole, isGuestRole, isChildBand } from "@/lib/audience";
import { useQuery } from "@tanstack/react-query";
import { HeaderSearchOptionsContext } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderSearch";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DrawerSectionsContext } from "@/shell/drawerSections";
import { NotFoundPage } from "@/shell/pages/NotFoundPage";
import { Navigate, Outlet, Route, Routes as RouterRoutes, useLocation, useMatch, useNavigate, useParams } from "react-router-dom";
import FullLayout from "@maipai/ui/src/dashboard/layouts/full/FullLayout";
import BlankLayout from "@maipai/ui/src/dashboard/layouts/blank/BlankLayout";
import { ThemeProvider } from "@maipai/ui/src/dashboard/context/shadcntheme/ThemeContext";
import { useHeaderExtra } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderExtraContext";
import { useLook } from "@/shell/useLook";
import { useEase } from "@/shell/useEase";
import { useAccent } from "@/shell/useAccent";
import { useAppearance } from "@/shell/useAppearance";
import { PageHeaderActions, PageHeaderTitle } from "@/shell/pageHeaderTitle";
import { loadChatPage, loadDashboardPage } from "@/shell/landingPreload";
import { ALL_APPS_PATH } from "@/shell/allAppsPath";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { PhoneMenuLinks, PhoneUpdatesLink, searchWithCoreApps } from "@/shell/phoneMenuLinks";
import { CustomizeRedirect, LegacySettingsRedirect, RETIRED_ACCOUNT_SECTIONS, SettingsEntryRedirect } from "@/shell/pages/settings/SettingsEntryRedirect";
import { meetsMinRole } from "@/apps/people/roles";
import { SignInPage } from "@/shell/pages/SignInPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { discardIncognitoThreads } from "@/apps/chat/chatThreadListAdapter";
import { api, isOwnerOrAdminRole, type Roster } from "@/lib/api";
import { pathAfterSignIn } from "@/shell/returnAfterSignIn";
import { useNotesAccess } from "@/apps/notes/useNotesAccess";
import { useFamilyCalendarAccess } from "@/apps/familyCalendar/useFamilyCalendarAccess";
const BROWSER_PATH = "/browser";
const NOTES_PATH = "/notes";
const FAMILY_CALENDAR_PATH = "/family-calendar";
const MEMORY_PATH = "/memory";
import { notify } from "@/lib/notify";
import { AudioSessionProvider } from "@/shell/audioSessionContext";
import { MediaHostProvider, MediaLinkRedirect } from "@/shell/mediaHost";
import { AdultLockProvider } from "@maipai/ui/src/elements/adult-lock";
import { AdultLockController, useAdultLockProps } from "@/shell/AdultLockHost";
import { AdDetailsHost } from "@/shell/skip/AdDetailsSheet";
import { ImmersivePlayerBack } from "@/shell/ImmersivePlayerBack";
import { GlobalMiniPlayer } from "@/shell/GlobalMiniPlayer";
import { ErrorBoundary } from "@maipai/ui/src/primitives/ErrorBoundary";
import { MusicPlayerBar } from "@/shell/music/MusicPlayerBar";
import { useReportNowPlaying } from "@/shell/music/useReportNowPlaying";
import { musicPaneTabs } from "@/shell/music/MusicQueuePane";
import { isMusicTab, musicPane, useMusicPane } from "@/shell/music/musicPane";
import { OPEN_FILE_EVENT } from "@/apps/code/openFile";
import { OPEN_WORKSPACE_CHANGES_EVENT, OPEN_WORKSPACE_PANE_EVENT, setWorkspacePaneOpen } from "@/shell/workspacePaneSignal";
import { useChatWorkspace, mergeWorkspaceTabs, orderWorkspaceTabs, rememberCodingPane, recalledCodingPane, codingPaneCssWidth, recalledCodingPaneWidth, rememberCodingPaneWidth } from "@/shell/chatWorkspacePane";
import { ChatWorkspaceTabs } from "@/shell/ChatWorkspaceTabs";
import { ProgressTab } from "@/apps/progress/ProgressTab";
import { OPEN_PROGRESS_EVENT, showWaiting } from "@/apps/progress/progressEvents";
import type { WorkRef } from "@/apps/progress/workStatusApi";
import { useCodeLinkTab } from "@/shell/useCodeLinkTab";
import { ChatWorkspaceControls } from "@/shell/ChatWorkspaceControls";
import { chatShellFrame } from "@/apps/chat/chatShellHeaderMode";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { IncognitoProvider, INCOGNITO_DISCARDED_EVENT, useIncognitoContext } from "@/shell/incognitoContext";
import { MemoriesToMemory, LegacyProfileMemoriesRedirect } from "@/shell/MemoriesRedirect";
import { InstallDock } from "@/shell/InstallDock";
import { CompanionPreview } from "@maipai/ui/src/elements/companion-preview";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { CompanionAvatar } from "@maipai/ui/src/elements/companion-avatar";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { Avatar, AvatarImage } from "@maipai/ui/src/elements/ui/avatar";
import { Avatar as SeededAvatar } from "@maipai/ui/src/primitives/Avatar";
import { Button } from "@maipai/ui/src/elements/ui/button";
import { useAmbientCompanion } from "@/shell/useAmbientCompanion";
import { RobotFace } from "@maipai/ui/src/elements/robot-face";
import { companionWorkMarker, useWorkSeenAt } from "@/shell/companionWork";
import { AmbientRingProvider, ambientRingFromWake, effectiveAmbientRing, AMBIENT_DONE_CLEARED_EVENT, type AmbientRing, type AmbientWakeIndicator } from "@/shell/ambientRing";
import { ChatAvailabilityContext, useChatAvailability } from "@/apps/chat/useChatAvailability";
import { RailProfile } from "@/shell/RailProfile";
import { CodeMovedNotice, CodeRoute } from "@/shell/CodeRoute";
import { CodeAlias } from "@/shell/codeAlias";
import { IncomingCall } from "@/shell/IncomingCall";
import { BrowserAlerts } from "@/shell/BrowserAlerts";
import { useAppBadge } from "@/shell/useAppBadge";
import { AlarmRinger } from "@/shell/AlarmRinger";
import { useWakeWordListening } from "@/apps/chat/useWakeWordListening";
import { LauncherBubble } from "@maipai/ui/src/elements/launcher-bubble";
import { useStatusApps } from "@/shell/useStatusApps";
import { railApps } from "@/shell/appCatalog";
import { RAIL_GROUPS, railAutoCollapseActive, railPinnedRoutes, routeAutoCollapses } from "@/shell/railGroups";
import { useRailExpanded } from "@/shell/useRailExpanded";
import { railItemsForCatalog } from "@/shell/railGroups";
import { PhoneNav } from "@maipai/ui/src/PhoneNav";
import { useAppCatalog } from "@/shell/useAppCatalog";
import { usePinnedApps } from "@/shell/usePinnedApps";
import { sidebarItemStatus } from "@/shell/statusApps";
import { UPDATES_PATH, updatesItemStatus, updatesRailDestination, usePendingUpdates } from "@/shell/usePendingUpdates";
import { chatCountProps, useChatWaitingCount } from "@/shell/sidebar/chatWaiting";
import { useShellCodeAttention } from "@/shell/useShellCodeAttention";
import { ACTIVITY_PATH, activityApprovalCountProps, activityItemStatus, useActivity, useActivityDot, waitingApprovalCount } from "@/shell/activity";
import { TabIdentityProvider } from "@/shell/tabIdentity";
import { useSessionLocked } from "@/shell/sessionLockContext";
import { packageAreaApps, usePackageAreas } from "@/shell/pages/settings/packageAreas";
import { activeAppHref, rememberLastAppRoute } from "@/shell/pages/settings/settingsBackLink";
import { retiredManagePageTarget } from "@/shell/pages/settings/settingsRedirects";
import { lazyNamed } from "@/shell/lazyNamed";
import { RouteFallback } from "@/shell/RouteFallback";
import { ActivityPopover } from "@maipai/ui/src/elements/activity-popover";
import { ACTIVITY_CLUSTER_CLASS, activitySlots, useActivityPopoverProps } from "@/shell/ActivityBell";
import { TaskFloat as TaskFloatElement } from "@maipai/ui/src/elements/task-float";
import { useTaskFloatProps } from "@/shell/useTaskFloatProps";
// BUNDLE-SPLIT-01: the tour library loads only when a tour starts.
const Tour = lazyNamed(() => import("@maipai/ui/src/primitives/Tour"), "Tour");
import { useTourRunner } from "@/shell/useTourRunner";
import { CompanionShellViewer } from "@/lib/companionShells";
import { RightPane } from "@maipai/ui/src/elements/right-pane";
import { useAmbientCompanionPane, readAmbientPaneState, type AmbientPaneControl, type AmbientPaneState } from "@/shell/AmbientCompanionPane";
import { useSideChat } from "@/shell/useSideChat";
import { AmbientHeaderProvider, CompanionPaneOpenProvider } from "@/shell/ambientHeaderContext";
import { AmbientPageContextProvider, ambientPageContextForRoute } from "@/shell/pageContext";
import { routeTitle } from "@/shell/routeHeader";
import { formatTime, formatUnit } from "@/lib/format";
import { installRoutePreloadListeners, registerRoutePreloaders, preloadRoute, preloadWhenIdle } from "@/lib/routePreload";
import { RouteScrollReset } from "@/shell/RouteScrollReset";
import { MainLandmarkFocus, SkipToMainLink } from "@/shell/ShellA11y";
import { ChatShortcutReference } from "@/shell/pages/ChatShortcutReference";
import { useActionCommands, runActionCommand } from "@/shell/commands/useActionCommands";
import { SheetCoordinator } from "@/shell/sheetCoordinator";
export { FRONTEND_ROUTE_PATTERNS } from "@/shell/routePatterns";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the pane tab shape belongs to the shell session; typed there later
export function musicHostedPaneProps<T extends { tabs?: any[]; overflowTabs?: string[] }>(ambientPaneProps: T, musicTabs: any[], workspaceTabs: any[], workspaceHeader?: { title: ReactNode; headerActions: ReactNode }) {
  return {
    ...ambientPaneProps,
    ...(workspaceHeader ? { title: workspaceHeader.title, headerActions: workspaceHeader.headerActions } : {}),
    tabs: mergeWorkspaceTabs(mergeWorkspaceTabs(ambientPaneProps.tabs ?? [], musicTabs), workspaceTabs),
    overflowTabs: [...(ambientPaneProps.overflowTabs ?? []), ...musicTabs.map((tab) => tab.id), ...workspaceTabs.map((tab) => tab.id)],
  };
}

/** The workspace controls live in the pane's own header (title slot and action slot), so they never push the page down and a click in them is not an outside click that closes the pane. */
export function workspacePaneHeader(): { title: ReactNode; headerActions: ReactNode } {
  return {
    title: <ChatWorkspaceControls part="title" fallback={i18n._({ id: "Folder", message: "Folder" })} />,
    headerActions: <ChatWorkspaceControls part="actions" />,
  };
}

// BUNDLE-SPLIT-01 (2026-10-17): every page but the two a person lands on (Home and Chat) loads on first visit, not
// with the shell. The shell chunk had grown to 3.84 MB against the 4 MiB PWA precache ceiling; the pages below hold
// charts, the media player, the settings libraries and the profile editors, which most visits never open.
// UI-SPEED-05: Home and Chat are split out too; main.tsx starts the landing one beside the shell chunk (`landingPreload.ts`).
const DashboardPage = lazyNamed(loadDashboardPage, "DashboardPage");
const ChatPage = lazyNamed(loadChatPage, "ChatPage");
const loadFamilyPage = () => import("@/shell/pages/FamilyPage");
const FamilyPage = lazyNamed(loadFamilyPage, "FamilyPage");
const loadCompanionsPage = () => import("@/shell/pages/CompanionsPage");
const CompanionsPage = lazyNamed(loadCompanionsPage, "CompanionsPage");
const CompanionDetailPage = lazyNamed(loadCompanionsPage, "CompanionDetailPage");
const loadCompanionFlowPage = () => import("@/shell/pages/companionFlow/CompanionFlowPage");
const CompanionFlowPage = lazyNamed(loadCompanionFlowPage, "CompanionFlowPage");
const loadProjectsPage = () => import("@/shell/pages/ProjectsPage");
const ProjectsPage = lazyNamed(loadProjectsPage, "ProjectsPage");
const loadPersonProfilePage = () => import("@/shell/pages/PersonProfilePage");
const PersonProfilePage = lazyNamed(loadPersonProfilePage, "PersonProfilePage");
const loadStoragePage = () => import("@/shell/pages/StoragePage");
const StoragePage = lazyNamed(loadStoragePage, "StoragePage");
const loadTrashPage = () => import("@/shell/pages/TrashPage");
const TrashPage = lazyNamed(loadTrashPage, "TrashPage");
const loadPerformancePage = () => import("@/shell/pages/PerformancePage");
const PerformancePage = lazyNamed(loadPerformancePage, "PerformancePage");
const loadTurnTracePage = () => import("@/shell/pages/TurnTracePage");
const TurnTracePage = lazyNamed(loadTurnTracePage, "TurnTracePage");
const loadUpdatesPage = () => import("@/shell/pages/UpdatesPage");
const UpdatesPage = lazyNamed(loadUpdatesPage, "UpdatesPage");
const loadRepairsPage = () => import("@/shell/pages/RepairsPage");
const RepairsPage = lazyNamed(loadRepairsPage, "RepairsPage");
const loadActivityPage = () => import("@/shell/pages/ActivityPage");
const ActivityPage = lazyNamed(loadActivityPage, "ActivityPage");
const UndoHistoryPage = lazyNamed(() => import("@/apps/settings/UndoHistorySection"), "UndoHistorySection");
const loadMadePage = () => import("@/shell/pages/MadePage");
const MadePage = lazyNamed(loadMadePage, "MadePage");
const loadStatusPage = () => import("@/shell/pages/StatusPage");
const StatusPage = lazyNamed(loadStatusPage, "StatusPage");
// AUDIT-DEAD-01: the chat showcase and the Elements adoption ledger (77 KB of JSON) are developer tools; `import.meta.env.DEV` is a
// build-time constant, so a production build drops the import, the route and the chunk (bundle.test.ts checks for the ledger).
const UiShowcasePage = import.meta.env.DEV ? lazyNamed(() => import("@/shell/pages/UiShowcasePage"), "UiShowcasePage") : null;
const loadBackupsPage = () => import("@/shell/pages/BackupsPage");
const BackupsPage = lazyNamed(loadBackupsPage, "BackupsPage");
const loadCommandsPage = () => import("@/shell/pages/CommandsPage");
const CommandsPage = lazyNamed(loadCommandsPage, "CommandsPage");
const loadPrivacyPage = () => import("@/shell/pages/PrivacyPage");
const PrivacyPage = lazyNamed(loadPrivacyPage, "PrivacyPage");
const loadUsersPage = () => import("@/shell/pages/UsersPage");
const UsersPage = lazyNamed(loadUsersPage, "UsersPage");
const loadFilesPage = () => import("@/shell/pages/FilesPage");
const FilesPage = lazyNamed(loadFilesPage, "FilesPage");
const loadReferencePage = () => import("@/shell/pages/ReferencePage");
const ReferencePage = lazyNamed(loadReferencePage, "ReferencePage");
const loadBrowserPage = () => import("@/shell/pages/BrowserPage");
const BrowserPage = lazyNamed(loadBrowserPage, "BrowserPage");
const loadWikipediaPage = () => import("@/shell/pages/WikipediaPage");
const WikipediaPage = lazyNamed(loadWikipediaPage, "WikipediaPage");
const loadMusicLikeThisPage = () => import("@/shell/pages/MusicLikeThisPage");
const MusicLikeThisPage = lazyNamed(loadMusicLikeThisPage, "MusicLikeThisPage");
const loadNewsDiscussPage = () => import("@/shell/pages/NewsDiscussPage");
const NewsDiscussPage = lazyNamed(loadNewsDiscussPage, "NewsDiscussPage");
const loadPackageAppPage = () => import("@/shell/pages/PackageAppPage");
const PackageAppPage = lazyNamed(loadPackageAppPage, "PackageAppPage");
const loadCodePage = () => import("@/apps/code/CodePage");
const CodePage = lazyNamed(loadCodePage, "CodePage");
const loadCodeProjectsRoutes = () => import("@/apps/projects/ProjectsRoutes");
const CodeProjectsRoutes = lazyNamed(loadCodeProjectsRoutes, "ProjectsRoutes");
const loadMediaHomePage = () => import("@/shell/pages/MediaHomePage");
const MediaHomePage = lazyNamed(loadMediaHomePage, "MediaHomePage");
const loadMediaSearchPage = () => import("@/shell/pages/MediaSearchPage");
const MediaSearchPage = lazyNamed(loadMediaSearchPage, "MediaSearchPage");
const loadAllAppsPage = () => import("@/shell/pages/AllAppsPage");
const AllAppsPage = lazyNamed(loadAllAppsPage, "AllAppsPage");
const loadMicTestPage = () => import("@/shell/pages/MicTestPage");
const MicTestPage = lazyNamed(loadMicTestPage, "MicTestPage");
const loadSettingsAreaPage = () => import("@/shell/pages/settings/SettingsAreaPage");
const SettingsAreaPage = lazyNamed(loadSettingsAreaPage, "SettingsAreaPage");
const loadSettingsHomePage = () => import("@/shell/pages/settings/SettingsHomePage");
const SettingsHomePage = lazyNamed(loadSettingsHomePage, "SettingsHomePage");
const loadSetupReviewPage = () => import("@/apps/setup/SetupReviewPage");
const SetupReviewPage = lazyNamed(loadSetupReviewPage, "SetupReviewPage");


// MEDIA-POLISH-01: package app pages load on demand. They carry the schema interpreter, the kit Player and Media Chrome, which pushed
// the Routes chunk past the 4 MiB service-worker precache ceiling (vite.config.ts, src/apps/setup/preview/bundle.test.ts).
const loadRemindersPage = () => import("@/apps/reminders/RemindersPage").then((m) => ({ default: m.RemindersPage }));
/** Task links sent before TASK-07 point at /reminders/tasks/:id; they open the task page under Activity. */
function LegacyTaskRedirect() { const { id = "" } = useParams(); return <Navigate to={`/activity/tasks/${encodeURIComponent(id)}`} replace />; }
const loadErrandTaskPage = () => import("@/apps/reminders/ErrandTaskPage").then((m) => ({ default: m.ErrandTaskPage }));
const loadScheduledPage = () => import("@/apps/scheduled/ScheduledPage").then((m) => ({ default: m.ScheduledPage }));
const loadTrackersPage = () => import("@/apps/trackers/TrackersPage").then((m) => ({ default: m.TrackersPage }));
const RemindersPage = lazy(loadRemindersPage);
const loadCalendarPage = () => import("@/apps/calendar/CalendarPage").then((m) => ({ default: m.CalendarPage }));
const CalendarPage = lazy(loadCalendarPage);
const loadMoneyPage = () => import("@/apps/money/MoneyPage").then((m) => ({ default: m.MoneyPage }));
const MoneyPage = lazy(loadMoneyPage);
const ErrandTaskPage = lazy(loadErrandTaskPage);
const ScheduledPage = lazy(loadScheduledPage);
const TrackersPage = lazy(loadTrackersPage);
const loadGoalsPage = () => import("@/apps/goals/GoalsPage").then((m) => ({ default: m.GoalsPage }));
const GoalsPage = lazy(loadGoalsPage);
const loadFamilyCalendarPage = () => import("@/apps/familyCalendar/FamilyCalendarPage").then((m) => ({ default: m.FamilyCalendarPage }));
const loadNotesPage = () => import("@/apps/notes/NotesPage").then((m) => ({ default: m.NotesPage }));
const FamilyCalendarPage = lazy(loadFamilyCalendarPage);
const NotesPage = lazy(loadNotesPage);
const loadMemoryPage = () => import("@/apps/memory/MemoryPage").then((m) => ({ default: m.MemoryPage }));
const MemoryPage = lazy(loadMemoryPage);
const loadClockPage = () => import("@/apps/clock/ClockPage").then((m) => ({ default: m.ClockPage }));
const ClockPage = lazy(loadClockPage);
const loadHousePage = () => import("@/shell/pages/HousePage");
const HousePage = lazyNamed(loadHousePage, "HousePage");

/** The pages the main menu opens; their code is fetched while the shell is idle so the first click draws at once. */
const MAIN_MENU_PATHS = ["/", "/chat", "/media", "/files", "/people", "/settings"] as const;

registerRoutePreloaders({
  "/people": loadFamilyPage,
  "/people/:id": loadPersonProfilePage,
  "/companions": loadCompanionsPage,
  "/companions/create": loadCompanionFlowPage,
  "/companions/:id/create": loadCompanionFlowPage,
  "/companions/:id": loadCompanionsPage,
  "/chat/projects": loadProjectsPage,
  "/storage": loadStoragePage,
  "/storage/trash": loadTrashPage,
  "/performance": loadPerformancePage,
  "/trace/:turnId": loadTurnTracePage,
  "/updates": loadUpdatesPage,
  "/repairs": loadRepairsPage,
  "/activity": loadActivityPage,
  "/made": loadMadePage,
  "/status": loadStatusPage,
  "/backups": loadBackupsPage,
  "/commands": loadCommandsPage,
  "/privacy": loadPrivacyPage,
  "/users": loadUsersPage,
  "/files": loadFilesPage,
  "/reference/*": loadReferencePage,
  "/browser": loadBrowserPage,
  "/wikipedia/*": loadWikipediaPage,
  "/apps/audio/like-this": loadMusicLikeThisPage,
  "/apps/news/discuss": loadNewsDiscussPage,
  "/apps/code/*": loadCodePage,
  "/projects/*": loadCodeProjectsRoutes,
  "/apps/*": loadPackageAppPage,
  "/": loadDashboardPage,
  "/chat": loadChatPage,
  "/chat/*": loadChatPage,
  "/media": loadMediaHomePage,
  "/media/search": loadMediaSearchPage,
  "/all-apps": loadAllAppsPage,
  "/mic-test": loadMicTestPage,
  "/settings": loadSettingsHomePage,
  "/settings/:section?/:detailId?": loadSettingsAreaPage,
  "/setup/review": loadSetupReviewPage,
  "/reminders": loadRemindersPage,
  "/scheduled": loadScheduledPage,
  "/calendar": loadCalendarPage,
  "/money": loadMoneyPage,
  "/trackers": loadTrackersPage,
  "/goals": loadGoalsPage,
  "/clock": loadClockPage,
  "/notes": loadNotesPage,
  "/family-calendar": loadFamilyCalendarPage,
  "/memory": loadMemoryPage,
  "/house": loadHousePage,
});

/** The migrated root route tree (docs/plans/shell-on-shadcndashboard-
 * 2026-09-21.md, step 1): mounts the template's
 * FullLayout with Home's sidebar items as data and the template's own
 * views on Home's real data - SHELL-01 and SHELL-03 through SHELL-08
 * have all landed (2026-09-21 to 25); SHELL-02 (`/chat`) is still
 * in progress, see below. The "own demo data" this comment used to say
 * is stale everywhere else, corrected 2026-09-25.
 *
 * `/chat` (CHAT-SDK-01 landed the `@assistant-ui/react@0.15.21`
 * bump the Elements need; SHELL-02 is the wiring, one slice at a
 * time): the Elements thread and composer on Home's existing
 * streaming adapter, real turns, reply text and reasoning rendering
 * (slice 1), joined by the thread list and history (slice 2).
 * ChatPage.tsx's own header names what's still a follow-up slice
 * (attachments, suggestions, tools, artifacts, read-aloud).
 *
 * A null person renders `SignedOutRoutes` instead of the
 * authenticated tree, including the profile picker at `/sign-in`.
 */
// CHAT-HEADER-02: a sibling of the chat route, never an ancestor of
// it - `ChatPage.tsx` already owns `HeaderExtraLeft` for its own
// lifetime (`useHeaderExtra(ChatHeaderBar)`), and `useHeaderExtra`'s
// own effect only fires on mount/unmount of its CALLER, not on every
// route change. Nesting this as an ancestor of chat too would race
// the two calls' mount order on navigating into or out of chat,
// sometimes leaving the slot on the wrong component (found designing
// this, not live) - a true sibling route means only one of the two
// is ever mounted for a given `//*` path, so each owns the slot
// cleanly for its own lifetime, the same pattern chat already proves.
const pageOnlyTitles = (): Record<string, string> => ({
  "/storage": i18n._({ id: "Storage", message: "Storage" }),
  "/performance": i18n._({ id: "Performance", message: "Performance" }),
  "/updates": i18n._({ id: "Updates", message: "Updates" }),
  "/repairs": i18n._({ id: "Repairs", message: "Repairs" }),
  "/status": i18n._({ id: "System health", message: "System health" }),
  "/backups": i18n._({ id: "Backups", message: "Backups" }),
  "/commands": i18n._({ id: "Commands", message: "Commands" }),
  "/users": i18n._({ id: "Users", message: "Users" }),
  "/dev/ui": i18n._({ id: "Chat showcase", message: "Chat showcase" }),
});

function LegacyAudioRedirect() {
  const location = useLocation();
  return <Navigate to={{ pathname: location.pathname.replace(/^\/apps\/music(?=\/|$)/, "/apps/audio"), search: location.search, hash: location.hash }} replace />;
}

function LegacyVideoRedirect() {
  const location = useLocation();
  return <Navigate to={{ pathname: location.pathname.replace(/^\/apps\/videos(?=\/|$)/, "/apps/video"), search: location.search, hash: location.hash }} replace />;
}

/** VF-IA-01: From a picture and Animate are folded into Create (its Image slot makes the same video), so their old routes land there with the query string and the hash kept. */
function LegacyCreateRedirect() {
  const location = useLocation();
  return <Navigate to={{ pathname: "/apps/video/create", search: location.search, hash: location.hash }} replace />;
}

/** VF-STUBS-01: the three "coming soon" Discover pages are gone; their old routes open the Library. */
function LegacyLibraryRedirect() {
  const location = useLocation();
  return <Navigate to={{ pathname: "/apps/video/library", search: location.search, hash: location.hash }} replace />;
}

/** VF-IA-02 (a): Trim and join is the Studio (it already rendered the same timeline); its old route opens the Studio with the clip kept. */
function LegacyStudioRedirect() {
  const location = useLocation();
  return <Navigate to={{ pathname: "/apps/video/studio", search: location.search, hash: location.hash }} replace />;
}

/** ELEMENTS-HOME-01: the Image app's cast pages moved to the Elements app (the package `elements`; not a kit Element). Productions and Character sheet had no new home: they go to Image's own front page. */
const ELEMENTS_MOVED: Readonly<Record<string, string>> = { characters: "/apps/elements/characters", places: "/apps/elements/places", props: "/apps/elements/props", productions: "/apps/image", "character-sheet": "/apps/image" };
function LegacyImageCastRedirect({ page }: { page: string }) {
  const location = useLocation();
  return <Navigate to={{ pathname: ELEMENTS_MOVED[page]!, search: location.search, hash: location.hash }} replace />;
}

function PageHeaderLayout() {
  const { pathname } = useLocation();
  useHeaderExtra(PageHeaderTitle, PageHeaderActions);
  // Issue 187: a page in the app catalog takes its title from there (one definition); only pages outside the catalog name themselves here.
  const path = pathname.replace(/\/$/, "") || "/";
  // A turn trace has one page per turn id, so its title is matched by prefix; without it the page has no level-1 heading (AUDIT-FE-STATES-01 dropped the page's own).
  const title = pageOnlyTitles()[path] ?? (path.startsWith("/trace/") ? i18n._({ id: "Turn trace", message: "Turn trace" }) : routeTitle(path));
  return (
    <>
      {title ? <h1 className="sr-only">{title}</h1> : null}
      <Suspense fallback={<RouteFallback variant="list" />}><Outlet /></Suspense>
    </>
  );
}

/** The one install line, pinned to the bottom of every page for everyone signed in. Admins and the owner can
 * open it for details; the Home settings AI page already shows its own copy. */
function ShellInstallStrip({ person }: { person: Roster }) {
  const { pathname } = useLocation();
  if (pathname === "/settings/ai-media/models") return null;
  return <InstallDock admin={meetsMinRole(person.role, "admin")} />;
}

// HOME-UI-04d: `useAppearance` calls the vendored `useTheme()`, so
// it has to run inside `<ThemeProvider>`, not above it - a small inner
// component rather than inlining the hook call in `Routes` itself,
// which needs to return `<ThemeProvider>` before anything inside it
// can call a hook that reads from it.
function RoutesInner({ person, onPersonChange, onSignedOut }: { person: Roster; onPersonChange: () => void | Promise<void>; onSignedOut: () => void }) {
  return <SheetCoordinator><SkipToMainLink /><RouteScrollReset /><MainLandmarkFocus /><RoutesInnerContent person={person} onPersonChange={onPersonChange} onSignedOut={onSignedOut} /></SheetCoordinator>;
}

function RoutesInnerContent({ person, onPersonChange, onSignedOut }: { person: Roster; onPersonChange: () => void | Promise<void>; onSignedOut: () => void }) {
  useEffect(() => installRoutePreloadListeners(preloadRoute), []);
  useEffect(() => preloadWhenIdle(MAIN_MENU_PATHS), []);
  useReportNowPlaying();
  const location = useLocation();
  const everyApp = useAppCatalog();
  // ACTIVITY-PAGE-01: a guest has no jobs of their own, so no Activity entry in the rail, the drawer or All apps.
  const notesAccess = useNotesAccess(person);
  const calendarAccess = useFamilyCalendarAccess(person);
  const appCatalog = useMemo(() => everyApp.filter((app) => !(isGuestRole(person.role) && app.to === ACTIVITY_PATH) && !(app.to === BROWSER_PATH && !(isOwnerOrAdminRole(person.role) || isAdultRole(person.role))) && !(app.to === NOTES_PATH && notesAccess !== true) && !(app.to === FAMILY_CALENDAR_PATH && calendarAccess !== true) && !(app.to === MEMORY_PATH && isGuestRole(person.role))), [everyApp, person.role, notesAccess, calendarAccess]);
  // The kit's phone layouts keep one column and the larger kid targets for a child (docs/design/phone-minimal-2026-10-25.md P4a):
  // the page says whose band it is, the kit's CSS reads it.
  useEffect(() => {
    document.documentElement.dataset.ageBand = person.age_band;
    return () => { delete document.documentElement.dataset.ageBand; };
  }, [person.age_band]);
  useAppearance(person.id);
  useLook(person.id);
  useEase(person.id);
  useAccent(person.accent);

  const pageContext = ambientPageContextForRoute(location.pathname, appCatalog);
  const adultLock = useAdultLockProps(person);
  return (
    <AudioSessionProvider personId={person.id}>
      <MediaHostProvider personId={person.id} ageBand={person.age_band}>
        <IncognitoProvider>
          <AmbientPageContextProvider base={pageContext}>
            <AdultLockProvider {...adultLock}>
              <AdultLockController />
              <RoutesWithIncognito person={person} onPersonChange={onPersonChange} onSignedOut={onSignedOut} appCatalog={appCatalog} />
            </AdultLockProvider>
          </AmbientPageContextProvider>
        </IncognitoProvider>
      </MediaHostProvider>
    </AudioSessionProvider>
  );
}

function RoutesWithIncognito({ person, onPersonChange, onSignedOut, appCatalog }: { person: Roster; onPersonChange: () => void | Promise<void>; onSignedOut: () => void; appCatalog: ReturnType<typeof useAppCatalog> }) {
  const location = useLocation();
  // WAKEUX-02: ChatPage listens for the word itself (it owns the call); on every other page this does, and Chat opens with the call running.
  const navigate = useNavigate();
  useEffect(() => {
    const listener = (event: Event) => {
      const conversationId = (event as CustomEvent<{ conversationId: string }>).detail?.conversationId;
      if (conversationId) navigate(`/apps/code?conversation=${encodeURIComponent(conversationId)}`, { state: { codeNew: true } });
    };
    window.addEventListener("maipai:open-code-new-session", listener);
    return () => window.removeEventListener("maipai:open-code-new-session", listener);
  }, [navigate]);
  const chatMatch = useMatch("/chat");
  const projectChatMatch = useMatch("/chat/projects/:id");
  const onChatPage = chatMatch !== null || projectChatMatch !== null;
  // On a phone the chat header already shows the companion's picture; a second round avatar at the top right repeats it.
  const onPhone = useBreakpoint().tier === "phone";
  // The kit's phone tier (under 720) is wider than the phone layout (under 640): 640 to 719 keeps the rail and the wide chat header, with the bell.
  const frame = chatShellFrame({ onChatPage, phoneLayout: useIsPhoneLayout(), phoneTier: onPhone });
  const phoneChat = !frame.bell;
  const onStudio = /^\/apps\/(video|image)\/studio(\/|$)/.test(location.pathname) && new URLSearchParams(location.search).has("clip");
  const legacySettingsQuery = new URLSearchParams(location.search).has("tab") || new URLSearchParams(location.search).has("section");
  const ambient = useAmbientCompanion(person);
  const [ring, setRing] = useState<AmbientRing>(null);
  const [findProblem, setFindProblem] = useState("");
  const [wakeIndicator, setWakeIndicator] = useState<AmbientWakeIndicator>(null);
  const selectedAppHref = activeAppHref(location.pathname, packageAreaApps(usePackageAreas().areas));
  const statusAppsQuery = useStatusApps();
  // ACTIVITY-PAGE-01 (S6, the Activity row): the quiet dot on the Activity entry, read from the hub's own list; no number.
  const activityDot = useActivityDot(!isGuestRole(person.role));
  const activity = useActivity(!isGuestRole(person.role));
  const approvalsWaiting = waitingApprovalCount(activity.data?.items ?? []);
  const activityCountProps = activityApprovalCountProps(approvalsWaiting);
  const chatWaitingProps = chatCountProps(useChatWaitingCount(person.id, isAdultBand(person.age_band)));
  useShellCodeAttention(person.id, isAdultBand(person.age_band));
  const pendingUpdates = usePendingUpdates(person);
  const activityPopover = useActivityPopoverProps(!isGuestRole(person.role), person.age_band, person.role === "owner" || person.role === "admin");
  const taskFloat = useTaskFloatProps(!isGuestRole(person.role));
  // LEFTNAV-APPS-01: the installed package apps this person may open (the hub's list, minus an Incognito-blocked app
  // while Incognito is on), pinned ones in the rail and all of them in the launcher at its foot.
  const { on: incognito, setOn: setIncognito } = useIncognitoContext();
  const chatAvailability = useChatAvailability();
  const [coarse, setCoarse] = useState(() => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [paneState, setPaneState] = useState(readAmbientPaneState);
  const paneControlRef = useRef<AmbientPaneControl | null>(null);
  const [paneRing, setPaneRing] = useState<AmbientRing>(null);
  const [lastLine, setLastLine] = useState("");
  const paneOpenRef = useRef(paneState.open);
  paneOpenRef.current = paneState.open;
  const onSideReply = useCallback((text: string) => {
    if (paneOpenRef.current || !text.trim()) return;
    setLastLine(text.split(/(?<=[.!?])\s+/).filter(Boolean).at(-1) ?? text.trim());
  }, []);
  const onPaneRing = useCallback((next: AmbientRing | undefined) => setPaneRing(next ?? null), []);
  const ambientCompanionId = ambient?.kind === "bot" ? ambient.companionId : ambient?.companion.id ?? "";
  const ambientDeviceId = ambient?.kind === "bot" ? ambient.device.id : undefined;
  const sideChat = useSideChat(person, ambientCompanionId, incognito, onSideReply, undefined, ambientDeviceId);
  const updatePaneState = (next: AmbientPaneState) => {
    setPaneState(next);
    try { window.localStorage.setItem("maipai.ambient.pane", JSON.stringify(next)); } catch { /* local storage may be unavailable */ }
    if (next.open) { setLastLine(""); setPreviewOpen(false); window.dispatchEvent(new Event(AMBIENT_DONE_CLEARED_EVENT)); }
  };
  const openChatWithCall = useCallback(() => {
    if (!ambient) { navigate("/chat?wake=1"); return; }
    updatePaneState({ ...paneState, open: true });
    paneControlRef.current?.startCall();
  }, [ambient, navigate, paneState]);
  const shellWake = useWakeWordListening({ person, onWake: openChatWithCall, active: !onChatPage, voiceOpen: sideChat.callActive });
  useAppBadge(true);
  const shellListeningLine = shellWake.indicator?.listening;
  const shellTurnOff = shellWake.indicator?.onTurnOff;
  useEffect(() => {
    if (!lastLine || paneState.open) return;
    setPreviewOpen(true);
    const timer = window.setTimeout(() => { setPreviewOpen(false); setLastLine(""); }, 6000);
    return () => window.clearTimeout(timer);
  }, [lastLine, paneState.open]);
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const media = matchMedia("(pointer: coarse)");
    const update = () => setCoarse(media.matches);
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  useEffect(() => {
    if (shellListeningLine && shellTurnOff) setWakeIndicator({ listening: shellListeningLine, onTurnOff: shellTurnOff });
    else if (!onChatPage) setWakeIndicator(null);
  }, [shellListeningLine, shellTurnOff, onChatPage]);
  useEffect(() => { if (coarse && wakeIndicator) setPreviewOpen(true); }, [coarse, wakeIndicator]);
  const ambientActivityQuery = useQuery({ queryKey: ["companion-dock-activity", ambientCompanionId || null], queryFn: () => api.companionActivity(ambientCompanionId), enabled: Boolean(ambientCompanionId) && !incognito, staleTime: 0, refetchOnWindowFocus: true });
  const [doneClearedAt, setDoneClearedAt] = useState(0);
  useEffect(() => { const clear = () => setDoneClearedAt(Date.now()); window.addEventListener(AMBIENT_DONE_CLEARED_EVENT, clear); return () => window.removeEventListener(AMBIENT_DONE_CLEARED_EVENT, clear); }, []);
  const ambientActivity = ambientActivityQuery.data?.activity.filter((item) => item.kind !== "chat") ?? [];
  const workSeenAt = useWorkSeenAt(ambientCompanionId);
  const backgroundRing: AmbientRing = companionWorkMarker(ambientActivity, Math.max(doneClearedAt, workSeenAt));
  const effectiveRing = effectiveAmbientRing(paneRing, ring, ambientRingFromWake(shellListeningLine ? { listening: shellListeningLine } : null), { needsYou: backgroundRing === "needs-you", working: backgroundRing === "working", done: backgroundRing === "done" });
  const currentApp = appCatalog.find((app) => location.pathname === app.to || location.pathname.startsWith(`${app.to}/`));
  const appName = currentApp?.label ?? (location.pathname === "/" ? "Home" : undefined);
  const ambientName = ambient?.kind === "bot" ? ambient.name : ambient?.companion.name;
  const botRingClass = ambient?.kind === "bot" ? effectiveRing === "listening" ? "rounded-xl ring-2 ring-muted-foreground/50" : effectiveRing === "thinking" ? "rounded-xl ring-2 ring-primary/60" : effectiveRing === "speaking" ? "rounded-xl ring-2 ring-primary" : "" : "";
  // COMP-05: the kit draws these rings on an animated face; a still or lettered companion gets the same ring from its button.
  const stillRing = ambient && ambient.kind !== "bot" && !ambient.clips && (effectiveRing === "working" || effectiveRing === "needs-you" || effectiveRing === "done") ? effectiveRing : undefined;
  // eslint-disable-next-line shadcn/no-arbitrary-values -- the status ink tokens have no Tailwind color names yet; a ring on the header avatar needs them
  const stillRingClass = stillRing === "needs-you" ? "rounded-full ring-2 ring-[var(--status-attention-ink)]" : stillRing === "working" ? "rounded-full ring-2 ring-muted-foreground/70" : stillRing === "done" ? "rounded-full ring-2 ring-[var(--status-done-ink)]" : "";
  const ambientTrigger = ambient ? <button type="button" className={`flex size-12 items-center justify-center ${botRingClass} ${stillRingClass}`} data-ring={stillRing} aria-label={wakeIndicator?.listening.startsWith("Listening for") ? `${ambientName}, listening` : ambientName} onClick={() => {
    updatePaneState({ ...paneState, open: true });
  }}>
    {ambient.kind === "bot" ? <RobotFace size="header" color={ambient.face.color as never} night={ambient.face.night} expression={ambient.presence === "sleeping" ? "sleeping" : ambient.presence === "offline" ? "offline" : "idle"} name={ambient.name} /> : ambient.clips ? <CompanionAvatar name={ambient.companion.name} clips={ambient.portrait ? { idle: { still: ambient.portrait, loop: true } } as never : ambient.clips} size="header" animated={false} ring={effectiveRing ?? "idle"} /> : ambient.still ? <Avatar><AvatarImage src={ambient.still} alt="" /></Avatar> : <SeededAvatar name={ambient.companion.name} seed={ambient.companion.id} />}
  </button> : null;
  const ambientTopRight = ambient ? <CompanionPreview
    name={ambientName!}
    trigger={ambientTrigger}
    ready={chatAvailability === "ready"}
    context={ambient.kind === "bot" ? (ambient.online ? ambient.room ? `In the ${ambient.room.toLowerCase()}${ambient.battery != null ? `, on battery ${formatUnit(ambient.battery, "percent")}` : ambient.onBattery === false ? ", plugged in" : ""}` : "Online" : `Offline since ${formatTime(ambient.device.lastSeenAt ?? ambient.device.createdAt, { hour: "numeric", minute: "2-digit" })}`) : appName ? `You're on ${appName}` : undefined}
    lastLine={lastLine || undefined}
    askPlaceholder={`Ask ${ambientName}`}
    onAsk={(text) => {
      paneControlRef.current?.ask(text);
    }}
    action={ambient.action ? <Button type="button" onClick={ambient.action.onClick}>{ambient.action.label}</Button> : ambient.kind === "bot" ? <>{findProblem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={findProblem} /> : null}<Button type="button" onClick={() => { setFindProblem(""); void api.findRobot(ambient.device.id).then(() => notify.success(ambient.online ? `${ambient.name} is chirping` : `Queued for when ${ambient.name} is back`)).catch(() => setFindProblem(i18n._({ id: "Could not reach {name}. Try again.", message: "Could not reach {name}. Try again.", values: { name: ambient.name } }))); }}>{i18n._({ id: "Find me", message: "Find me" })}</Button></> : undefined}
    listeningLine={wakeIndicator?.listening}
    onTurnOff={wakeIndicator?.onTurnOff}
    open={lastLine ? previewOpen : coarse ? (wakeIndicator ? true : previewOpen) : undefined}
    onOpenChange={setPreviewOpen}
    hoverCard="intent"
  /> : undefined;
  const ambientPaneProps = useAmbientCompanionPane({
    person, companionName: ambientName ?? "Companion", companionId: ambientCompanionId,
    avatar: null, clips: ambient?.kind === "companion" ? ambient.clips : undefined, still: ambient?.kind === "companion" ? ambient.still : undefined, mouthStill: ambient?.kind === "companion" ? ambient.mouthStill : undefined, pack: ambient?.kind === "companion" ? ambient.pack : undefined, bot: ambient?.kind === "bot" ? ambient.device : undefined, action: ambient?.action, incognito, state: paneState, onStateChange: updatePaneState,
    onRing: onPaneRing, wake: wakeIndicator,
    onContinue: (id) => { if (id) navigate(`/chat?conversation=${encodeURIComponent(id)}`); },
    side: sideChat,
  });
  const openAmbientCompanionRef = useRef(ambientPaneProps.openCompanionPane as (() => void) | undefined);
  openAmbientCompanionRef.current = ambientPaneProps.openCompanionPane as (() => void) | undefined;
  useEffect(() => {
    const open = () => openAmbientCompanionRef.current?.();
    window.addEventListener("maipai:open-companion-pane", open);
    return () => window.removeEventListener("maipai:open-companion-pane", open);
  }, []);
  paneControlRef.current = ambientPaneProps.control;
  // SEARCH-MODERN-04: the palette's empty query lists the person's own recent chats (the same actor-scoped list the chat
  // sidebar reads, nothing stored locally), and its "Ask" row sends the typed text to the companion as an ordinary message.
  const recentChats = useQuery({ queryKey: ["search-recents"], queryFn: () => api.conversationList(), staleTime: 60_000, enabled: !incognito });
  const actionCommands = useActionCommands();
  const studioOpen = /^\/apps\/(video|image|audio)\/studio(?:\/|$)/.test(location.pathname);
  const headerSearchOptions = useMemo(() => ({
    recents: incognito ? [] : (Array.isArray(recentChats.data) ? recentChats.data : []).slice(0, 5).map((c) => ({ kind: "conversation", id: c.id, title: c.title ?? "New Chat", href: `/chat?conversation=${encodeURIComponent(c.id)}` })),
    onAsk: ambient ? (text: string) => paneControlRef.current?.ask(text) : undefined,
    // WEB-TAB-03: the Web tab, for everyone but a guest; the server applies the household's sources and the age rules.
    webSearch: isGuestRole(person.role) ? undefined : (text: string) => api.searchWebResults(text),
    actions: [
      ...actionCommands,
      { kind: "action" as const, id: "home:new-chat", label: i18n._({ id: "New chat", message: "New chat" }) },
      { kind: "action" as const, id: "home:library", label: i18n._({ id: "Open Library", message: "Open Library" }) },
      { kind: "action" as const, id: "home:activity", label: i18n._({ id: "Open Activity", message: "Open Activity" }) },
      { kind: "action" as const, id: "home:settings", label: i18n._({ id: "Open Settings", message: "Open Settings" }) },
      { kind: "action" as const, id: "home:undo", label: i18n._({ id: "Undo", message: "Undo" }), disabled: !studioOpen, disabledReason: studioOpen ? undefined : i18n._({ id: "Open a clip in the Studio first", message: "Open a clip in the Studio first" }) },
      { kind: "action" as const, id: "home:redo", label: i18n._({ id: "Redo", message: "Redo" }), disabled: !studioOpen, disabledReason: studioOpen ? undefined : i18n._({ id: "Open a clip in the Studio first", message: "Open a clip in the Studio first" }) },
    ],
    onAction: (action: { id: string }) => {
      if (action.id.startsWith("home:")) {
        const destinations: Record<string, string> = { "home:new-chat": "/chat", "home:library": "/files", "home:activity": ACTIVITY_PATH, "home:settings": "/settings" };
        const destination = destinations[action.id];
        if (destination) navigate(destination);
        return;
      }
      runActionCommand(action.id);
    },
  }), [recentChats.data, ambient, person.role, incognito, actionCommands, studioOpen, navigate]);
  // SF-08c: Queue and Recent are two more tabs of this one right pane (rule S2). On a phone, or with no pane to give, the player bar opens
  // the same tabs in a drawer instead (`hosted` tells it which).
  const musicState = useMusicPane();
  const chatWorkspace = useChatWorkspace();
  const phoneLayout = useIsPhoneLayout();
  const musicHosted = !!ambient && !phoneLayout;
  // A conversation tied to a coding session (only an adult with coding on ever gets one) opens its workspace as a side column at desktop width,
  // a strip of its own beside the thread; a phone gets the same pane as a full-screen sheet (closed until asked for). Closing it is the person's choice and sticks for the next one.
  const codingChat = Boolean(chatWorkspace.sessionId);
  const codingSessionId = codingChat ? chatWorkspace.sessionId : null;
  // Below this width a column beside the thread would crush the reading column (rail, history, a 25rem pane and a readable thread need about 1360): the pane starts closed and opens as a sheet over it (never remembered as the desktop choice).
  const narrowScreen = useBreakpoint().under(1360);
  const [desktopOpen, setDesktopOpen] = useState(() => recalledCodingPane() !== "closed");
  const [sheetOpen, setSheetOpen] = useState(false);
  const codingOpen = narrowScreen ? sheetOpen : desktopOpen;
  const [codingWidth, setCodingWidth] = useState(recalledCodingPaneWidth);
  const resizeCodingPane = (px: number | null) => { setCodingWidth(px); rememberCodingPaneWidth(px); };
  const [codingPinned, setCodingPinned] = useState(true);
  const setCodingOpen = (open: boolean) => { if (narrowScreen) { setSheetOpen(open); return; } setDesktopOpen(open); rememberCodingPane(open); };
  // The chat header draws "Show workspace" in its own action row: it reads the pane state from here and asks for the pane by event.
  useEffect(() => { setWorkspacePaneOpen(!codingChat || codingOpen); return () => setWorkspacePaneOpen(false); }, [codingChat, codingOpen]); // the flag is the module's: a shell that goes away takes it along
  useEffect(() => { const open = () => setCodingOpen(true); window.addEventListener(OPEN_WORKSPACE_PANE_EVENT, open); return () => window.removeEventListener(OPEN_WORKSPACE_PANE_EVENT, open); });
  useEffect(() => { const open = () => { setCodingTab("code-changes"); setCodingOpen(true); }; window.addEventListener(OPEN_WORKSPACE_CHANGES_EVENT, open); return () => window.removeEventListener(OPEN_WORKSPACE_CHANGES_EVENT, open); });
  useEffect(() => { if (codingSessionId && recalledCodingPane() !== "closed") setDesktopOpen(true); }, [codingSessionId]);
  const orderedCodingTabs = orderWorkspaceTabs(chatWorkspace.tabs);
  useEffect(() => { const open = () => { if (!codingChat) return; setCodingTab("code-files"); setCodingOpen(true); }; window.addEventListener(OPEN_FILE_EVENT, open); return () => window.removeEventListener(OPEN_FILE_EVENT, open); });
  const [codingTab, setCodingTab] = useState<string>("");
  const codingActiveTab = orderedCodingTabs.some((tab) => tab.id === codingTab) ? codingTab : orderedCodingTabs[0]?.id ?? "";
  useEffect(() => { musicPane.setHosted(musicHosted); return () => musicPane.setHosted(false); }, [musicHosted]);
  const musicAsk = musicState.tab !== null ? musicState.nonce : 0;
  useEffect(() => { if (musicHosted && musicAsk > 0) setPaneState((current) => {
    if (current.open) return current;
    const next = { ...current, open: true };
    try { window.localStorage.setItem("maipai.ambient.pane", JSON.stringify(next)); } catch { /* local storage may be unavailable */ }
    return next;
  }); }, [musicHosted, musicAsk]);
  useEffect(() => { if (!paneState.open) musicPane.release(); }, [paneState.open]);
  // Esc closes the pane while a Music tab shows, unless the key belongs to a menu, a text box or a dialog.
  useEffect(() => {
    if (!musicHosted || musicState.tab === null || !paneState.open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [role="menu"], [role="dialog"], [role="listbox"], [role="combobox"]')) return;
      event.preventDefault();
      musicPane.release();
      updatePaneState({ ...paneState, open: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  // CODE-08 step 7 (C24): an old Code link's ?tab=code-notes opens that workspace tab once it registers.
  useCodeLinkTab({ search: location.search, scope: location.pathname, tabs: codingChat || musicHosted ? chatWorkspace.tabs : [], select: (id) => { if (codingChat) setCodingTab(id); else ambientPaneProps.onActiveTabChange(id as never); }, open: () => { if (codingChat) setCodingOpen(true); else updatePaneState({ ...paneState, open: true }); } });
  const ambientRightPane = ambient ? <RightPane
    {...ambientPaneProps}
    {...(musicHosted ? {
      ...musicHostedPaneProps(ambientPaneProps, musicPaneTabs(), codingChat ? [] : chatWorkspace.tabs, chatWorkspace.sessionId && String(musicState.tab ?? ambientPaneProps.activeTab).startsWith("code-") ? workspacePaneHeader() : undefined),
      activeTab: (musicState.tab ?? ambientPaneProps.activeTab) as never,
      onActiveTabChange: ((id: string) => { if (isMusicTab(id)) musicPane.select(id); else { musicPane.release(); ambientPaneProps.onActiveTabChange(id as never); } }) as never,
      onOpenChange: (open: boolean) => { if (!open) musicPane.release(); ambientPaneProps.onOpenChange(open); },
    } : {})}
    // PREP-44: beside the chat the pane takes its own width so the column shrinks; floating, it covered messages and the composer.
    pinned={ambientPaneProps.pinned || onChatPage}
  /> : undefined;
  // PREP-51: the Progress tab. A coding chat has it in its workspace strip; a plain chat gets a pane of its own.
  const [progressRef, setProgressRef] = useState<WorkRef | null>(null);
  useEffect(() => { setProgressRef(null); }, [location.pathname, location.search]);
  useEffect(() => {
    const open = (event: Event) => {
      const ref = (event as CustomEvent<WorkRef>).detail;
      // /apps/code draws its own pane (SessionView).
      if (location.pathname.startsWith("/apps/code")) return;
      if (paneState.open) updatePaneState({ ...paneState, open: false });
      if (codingChat && ref.kind === "coding") { setProgressRef(null); setCodingTab("code-progress"); setCodingOpen(true); }
      else setProgressRef(ref);
    };
    window.addEventListener(OPEN_PROGRESS_EVENT, open);
    return () => window.removeEventListener(OPEN_PROGRESS_EVENT, open);
  });
  // The workspace tabs are their own strip, never mixed into the companion's tabs. The companion's pane opens from its avatar and takes the column while it is open.
  const codingPane = codingChat && codingOpen && !paneState.open && orderedCodingTabs.length > 0 ? <RightPane
    open
    onOpenChange={setCodingOpen}
    pinned={codingPinned && !narrowScreen}
    onPinnedChange={setCodingPinned}
    companionTab={orderedCodingTabs[0]!}
    tabs={orderedCodingTabs.slice(1)}
    activeTab={codingActiveTab}
    onActiveTabChange={setCodingTab}
    title={<ChatWorkspaceControls part="pane-title" fallback={i18n._({ id: "Folder", message: "Folder" })} />}
    headerActions={<ChatWorkspaceControls part="pane-actions" />}
    width={codingPaneCssWidth(codingWidth)}
    {...(narrowScreen ? {} : { onWidthChange: resizeCodingPane, resizeLabel: i18n._({ id: "Resize the folder pane", message: "Resize the folder pane" }) })}
    phoneFullScreen
    overflowTabs={["code-activity", "code-notes", "code-unattended"]}
    avatar={null}
    pinLabel={i18n._({ id: "Pin pane", message: "Pin pane" })}
    closeLabel={i18n._({ id: "Close pane", message: "Close pane" })}
    label={i18n._({ id: "Folder", message: "Folder" })}
  /> : undefined;
  const progressPane = progressRef && !paneState.open ? <RightPane
    open
    onOpenChange={(open) => { if (!open) setProgressRef(null); }}
    pinned={codingPinned && !narrowScreen}
    onPinnedChange={setCodingPinned}
    companionTab={{ id: "progress", label: i18n._({ id: "Progress", message: "Progress" }), content: <ProgressTab key={progressRef.id} workRef={progressRef} onShow={() => { if (narrowScreen) setProgressRef(null); showWaiting(); }} /> }}
    activeTab="progress"
    onActiveTabChange={() => undefined}
    phoneFullScreen
    avatar={null}
    pinLabel={i18n._({ id: "Pin pane", message: "Pin pane" })}
    closeLabel={i18n._({ id: "Close pane", message: "Close pane" })}
    label={i18n._({ id: "Progress", message: "Progress" })}
  /> : undefined;
  // PREP-44: the floating task card stays left of an open side pane, never over its buttons.
  const taskFloatInset = onPhone ? undefined : codingPane ? codingPaneCssWidth(codingWidth) : progressPane || (ambient && paneState.open) ? "22rem" : undefined;
  const { pinned: pinnedRoutes, togglePin } = usePinnedApps(person.id);
  const railItems = railItemsForCatalog(appCatalog, [...railApps(appCatalog, pinnedRoutes).filter((app) => app.pinned).map((app) => app.url), ...(approvalsWaiting > 0 ? [ACTIVITY_PATH] : [])], updatesRailDestination(pendingUpdates));
  const railVisiblePins = railPinnedRoutes(railItems);
  const [railExpanded, setRailExpanded] = useRailExpanded(person.id);
  // The person opened the menu on a page that folds it by itself: that choice wins until they leave such pages.
  const [railUserExpanded, setRailUserExpanded] = useState(false);
  useEffect(() => { if (!routeAutoCollapses(location.pathname)) setRailUserExpanded(false); }, [location.pathname]);
  const locked = useSessionLocked();
  // The phone menu drawer's section list for the page that is open (a page with a section column sets it).
  const [drawerSections, setDrawerSections] = useState<ReactNode>(null);
  const packageTourPage = /^\/apps\/video\/create(?:\/|$)/.test(location.pathname) ? "video-create" : undefined;
  const tourRunner = useTourRunner(person, packageTourPage);
  const activeTour = tourRunner.active;
  const helpEntries = tourRunner.availableTours.length
    ? {
        label: i18n._({ id: "Show me around", message: "Show me around" }),
        items: tourRunner.availableTours.map(({ packageId, tour }) => ({
          label: tour.title,
          onSelect: () => { tourRunner.replay(packageId, tour.id); },
        })),
      }
    : undefined;

  useEffect(() => {
    rememberLastAppRoute(`${location.pathname}${location.search}${location.hash}`);
  }, [location.pathname, location.search, location.hash]);

  const onIncognitoChange = (on: boolean) => {
    if (on === incognito) return;
    // INCOGNITO-ANIM-01 (owner, 2026-10-06): the 800 ms wipe was scary.
    // Like ChatGPT's temporary chat there is no transition: the state flips
    // at once, and the label and frame arrive with it.
    setIncognito(on);
    if (!on) {
      // The state switches the chat adapter immediately; after temporary
      // sessions are discarded, tell the mounted chat runtime to reload
      // once more so its list cannot retain stale Incognito rows.
      void discardIncognitoThreads(person.id).then(() => {
        window.dispatchEvent(new Event(INCOGNITO_DISCARDED_EVENT));
      }).catch(() => notify.problem(i18n._({ id: "Could not discard Incognito chats. Try again.", message: "Could not discard Incognito chats. Try again." })));
    }
  };

  return (
    // CHAT-HEADER-01: wraps each root app page (a Route element, never a
    // per-page one) since FullLayout's own Header - where ChatHeaderBar
    // actually renders (a sibling of this Outlet, not a descendant) -
    // needs the SAME provider instance ChatPage writes into.
    <CompanionShellViewer.Provider value={person}>
    <DrawerSectionsContext.Provider value={setDrawerSections}>
    <TabIdentityProvider temporary={incognito} locked={locked} ageBand={person.age_band}>
    <ChatHeaderDataProvider>
      {frame.bottomBar && !onStudio ? <PhoneNav variant="floating" inset="pro" activePill="wide" labels="primary" entries={[
        { to: "/", icon: "home", label: i18n._({ id: "Home", message: "Home" }) },
        { to: "/chat", icon: "message-circle", label: i18n._({ id: "Chat", message: "Chat" }) },
        { to: "/media", icon: "cast", label: i18n._({ id: "Media", message: "Media" }) },
        { to: "/files", icon: "folder", label: i18n._({ id: "Library", message: "Library" }) },
      ]} /> : null}
      <BrowserAlerts person={person} />
      <CodeMovedNotice />
      <IncomingCall person={person} />
      <AlarmRinger person={person} />
      {/* When ambient mode is off, keep the docked launcher here; moving it to the top right is a later slice. */}
      {shellWake.indicator && !ambient ? <LauncherBubble docked open={false} unread={0} greeting="" prompts={[]} {...shellWake.indicator} /> : null}
      <ShellInstallStrip person={person} />
      <GlobalMiniPlayer />
      {chatWorkspace.sessionId ? <ChatWorkspaceTabs key={chatWorkspace.sessionId} sessionId={chatWorkspace.sessionId} /> : null}
      <ImmersivePlayerBack />
      <AdDetailsHost />
      {/* A fault inside the song bar must never blank the page: it fails quietly (the song stops, the page stays). */}
      <ErrorBoundary fallback={null}><MusicPlayerBar /></ErrorBoundary>
      {activeTour ? (
        <Suspense fallback={<RouteFallback variant="strip" />}><Tour
          steps={activeTour.tour.steps.map((step) => ({
            target: step.target ? `[${["data", "tour"].join("-")}="${CSS.escape(step.target)}"]` : undefined,
            title: (person.age_band && person.age_band !== "adult" ? step.title_by_audience?.[person.age_band] : undefined) ?? step.title ?? activeTour.tour.title,
            body: (person.age_band && person.age_band !== "adult" ? step.body_by_audience?.[person.age_band] : undefined) ?? step.body ?? "",
            placement: step.placement,
            media: step.media,
            tryIt: step.try_it,
          }))}
          onFinish={() => activeTour.progress("completed", activeTour.tour.steps.at(-1)?.id)}
          onSkip={() => activeTour.progress("skipped")}
          onTargetMissing={activeTour.missing}
          onTryIt={({ navigate: destination, state }) => { if (destination) navigate(destination, { state }); }}
        /></Suspense>
      ) : null}
      <ChatAvailabilityContext.Provider value={chatAvailability}>
      <AmbientRingProvider value={ring} onChange={setRing} wake={wakeIndicator} onWakeChange={setWakeIndicator}>
      <AmbientHeaderProvider value={paneState.open || onChatPage ? null : ambientTopRight}>
      <CompanionPaneOpenProvider value={Boolean(ambient) && paneState.open}>
      <WakeWordPersonContext.Provider value={person}>
      <RouterRoutes>
        {/* HOME-UI-02d: the old Memories page now lives on the signed-in
            person's own profile. Preserve both old bookmarks and deep
            links (including ?ids=...) through the existing redirect. */}
        <Route path="memories" element={<MemoriesToMemory />} />
        {/* Reachable only while signed out (SignedOutRoutes below) -
            an already-authenticated visit to this URL has nothing to do
            here, so it bounces to the dashboard instead of a blank
            no-match. */}
        <Route path="sign-in" element={<SignedInAtSignInRedirect />} />
        {/* SHELL-SEARCH-02: api.search, home's own header wiring for the
            kit's HeaderSearch remote prop (FullLayout -> Header ->
            HeaderSearch, a plain prop threaded down since FullLayout is
            the one component this file actually instantiates itself). */}
        {/* THEME-TOGGLE-01 (2026-09-26): light/dark already lives at
            Settings > Me > Appearance (ui.appearance) - the header's
            own shortcut duplicated it, so it's off here. */}
        {/* RAIL-01 (owner's layout, 2026-10-06; design rule S1): the
            permanent 56px app rail. Search sits at its top, the apps below,
            and the profile at its bottom opens the one menu that holds
            Notifications, System health, Incognito, Settings, help and Log
            out. Pages draw their own slim title bar; chat draws its own
            beside the history column. */}
        <Route element={<HeaderSearchOptionsContext.Provider value={headerSearchOptions}><><FullLayout headerSurface="glass-on-scroll" rail={{ items: railItems.map((item) => item.href === ACTIVITY_PATH && activityCountProps ? { ...item, ...activityCountProps } : item.href === "/chat" && chatWaitingProps ? { ...item, ...chatWaitingProps } : item), groups: RAIL_GROUPS.filter((group) => group.id !== "tools" || railVisiblePins.length > 0).map((group) => ({ ...group, label: group.label ? i18n._({ id: group.label, message: group.label } ) : undefined })), expanded: railExpanded && !isChildBand(person.age_band) && document.documentElement.getAttribute("data-ease-targets") !== "large", onExpandedChange: (value: boolean) => { setRailExpanded(value); setRailUserExpanded(value); }, autoCollapse: railAutoCollapseActive(location.pathname, railUserExpanded) }} topRight={paneState.open || phoneChat ? undefined : <>{!isGuestRole(person.role) ? <div className={ACTIVITY_CLUSTER_CLASS}>{activitySlots(activityPopover).map((slot) => <span key={slot.key} className={slot.className}><ActivityPopover {...slot.props} /></span>)}</div> : null}{onChatPage ? null : ambientTopRight}</>} hideMobileMenu={phoneChat} topRightBand={frame.titleBar} fallbackTitle={!frame.titleBar ? undefined : location.pathname.startsWith("/settings") ? i18n._({ id: "Settings", message: "Settings" }) : appName ?? (location.pathname === "/" ? i18n._({ id: "Home", message: "Home" }) : undefined)} rightPane={codingPane ?? progressPane ?? ambientRightPane} mobileSections={<>{pendingUpdates.length > 0 ? <PhoneUpdatesLink label={i18n._({ id: "Update available", message: "Update available" })} title={updatesItemStatus(pendingUpdates)?.title ?? ""} /> : null}{drawerSections}<div className="mt-3 border-t border-border pt-3"><PhoneMenuLinks /></div></>} activeAppHref={selectedAppHref} railApps={railApps(appCatalog, pinnedRoutes).map((app) => ({ ...app, pinned: app.pinned && railVisiblePins.includes(app.url) }))} railCoreDestinations={[{ name: i18n._({ id: "Media", message: "Media" }), url: "/media", icon: "cast" }]} onRailAppPinChange={(url) => togglePin(url)} railAllAppsHref={ALL_APPS_PATH} settingsHref="/settings" headerSearchRemote={(query) => searchWithCoreApps(query, appCatalog, incognito)} railTourId="shell.rail" railItemTourId={(item) => item.url === "/chat" ? "rail.chat" : undefined} incognitoTourId="shell.incognito" railProfile={<RailProfile person={person} incognito={incognito} onIncognitoChange={onIncognitoChange} onSignedOut={onSignedOut} helpEntries={helpEntries} />} sidebarItemStatus={(item) => item.url === ACTIVITY_PATH ? activityItemStatus(activityDot) : item.url === UPDATES_PATH ? updatesItemStatus(pendingUpdates) : sidebarItemStatus(statusAppsQuery.data ?? [], item)} />{taskFloat.visible ? <TaskFloatElement jobs={taskFloat.jobs} onOpen={taskFloat.onOpen} onStop={taskFloat.onStop} endInset={taskFloatInset} /> : null}</></HeaderSearchOptionsContext.Provider>}>
          <Route path="chat" element={<Suspense fallback={<RouteFallback variant="chat" />}><ChatPage person={person} /></Suspense>} />
          <Route path="chat/projects" element={<ProjectsPage person={person} />} />
          <Route path="chat/projects/:id" element={<Suspense fallback={<RouteFallback variant="chat" />}><ChatPage person={person} /></Suspense>} />
          {/* J-ui: the coding Projects screens (computers, repositories, worktrees). A person with coding off is sent home inside the route. */}
          <Route path="projects/*" element={<Suspense fallback={<RouteFallback variant="list" />}><CodeProjectsRoutes person={person} /></Suspense>} />
          {/* Like Chat, Library owns its page header and leaves FullLayout's phone menu clearance intact. */}
          <Route path="files" element={<FilesPage person={person} />} />
          <Route path="media" element={<MediaHomePage />} />
          <Route path="media/search" element={<MediaSearchPage />} />
          {/* APP-SET-02 (RULES S4): the settings areas draw no slim title bar,
              like ChatGPT's own settings page: the column title is the page's
              heading, so these routes sit beside chat, outside
              PageHeaderLayout. `/settings` and every old `?tab=` link
              replace to the page that holds them now; `/customize` is gone. */}
          <Route path="storage/trash" element={<TrashPage person={person} />} />
          <Route path="settings" element={legacySettingsQuery ? <SettingsEntryRedirect person={person} /> : <Suspense fallback={<RouteFallback variant="settings" />}><SettingsHomePage person={person} /></Suspense>} />
          <Route path="settings/home/robot/:robotId" element={<LegacySettingsRedirect person={person} />} />
          <Route path="settings/home" element={<LegacySettingsRedirect person={person} />} />
          <Route path="settings/home/:legacySection" element={<LegacySettingsRedirect person={person} />} />
          {RETIRED_ACCOUNT_SECTIONS.map((name) => <Route key={name} path={`settings/account/${name}`} element={<LegacySettingsRedirect person={person} />} />)}
          <Route path="settings/chat/:legacySection" element={<LegacySettingsRedirect person={person} />} />
          <Route path="settings/:section?/:detailId?/:subId?" element={<Suspense fallback={<RouteFallback variant="settings" />}><SettingsAreaPage person={person} onPersonChange={onPersonChange} /></Suspense>} />
          {/* ENGINES-AI-01: the Manage pages that moved into Home settings are links that land on their section. */}
          {["voices", "engines", "models", "devices"].map((path) => (
            <Route key={path} path={path} element={<Navigate to={retiredManagePageTarget(`/${path}`, { canManageHousehold: meetsMinRole(person.role, "admin") }) ?? "/settings/account/profile"} replace />} />
          ))}
          <Route path="customize" element={<CustomizeRedirect person={person} />} />
          {/* APP-KIND-04: every installed package app, with no rebuild. Static routes win over this splat.
              MEDIA-POLISH-01 (RULES S2): an app draws its own header, so app pages sit outside PageHeaderLayout, whose
              title bar had no entry for them and drew an empty 52 px strip above every app. */}
          <Route path="apps/music/*" element={<LegacyAudioRedirect />} />
          <Route path="apps/videos/*" element={<LegacyVideoRedirect />} />
          <Route path="apps/video/from-picture" element={<LegacyCreateRedirect />} />
          <Route path="apps/video/animate" element={<LegacyCreateRedirect />} />
          <Route path="apps/video/trim" element={<LegacyStudioRedirect />} />
          <Route path="apps/video/new-uploads" element={<LegacyLibraryRedirect />} />
          <Route path="apps/video/channels" element={<LegacyLibraryRedirect />} />
          <Route path="apps/video/categories" element={<LegacyLibraryRedirect />} />
          <Route path="apps/image/characters" element={<LegacyImageCastRedirect page="characters" />} />
          <Route path="apps/image/places" element={<LegacyImageCastRedirect page="places" />} />
          <Route path="apps/image/props" element={<LegacyImageCastRedirect page="props" />} />
          <Route path="apps/image/productions" element={<LegacyImageCastRedirect page="productions" />} />
          <Route path="apps/image/character-sheet" element={<LegacyImageCastRedirect page="character-sheet" />} />
          <Route path="apps/audio/like-this" element={<Suspense fallback={<RouteFallback variant="list" />}><MusicLikeThisPage person={person} /></Suspense>} />
          <Route path="apps/news/discuss" element={<Suspense fallback={<RouteFallback variant="list" />}><NewsDiscussPage person={person} /></Suspense>} />
          <Route path="code" element={<CodeAlias />} />
          <Route path="code/*" element={<CodeAlias />} />
          <Route path="apps/code/*" element={<CodeRoute legacy={<Suspense fallback={<RouteFallback variant="list" />}><CodePage /></Suspense>} />} />
          <Route path="apps/*" element={<Suspense fallback={<RouteFallback variant="list" />}><PackageAppPage person={person} tourRunner={tourRunner} /></Suspense>} />
          <Route element={<PageHeaderLayout />}>
            <Route index element={<Suspense fallback={<RouteFallback variant="list" />}><DashboardPage person={person} /></Suspense>} />
            <Route path="companions" element={<CompanionsPage />} />
            <Route path="companions/create" element={<CompanionFlowPage />} />
            <Route path="companions/:id/create" element={<CompanionFlowPage />} />
            <Route path="companions/start" element={<Navigate to="/companions/create" replace />} />
            <Route path="companions/new" element={<Navigate to="/companions/create" replace />} />
            <Route path="companions/:id/edit" element={<CompanionEditRedirect />} />
            <Route path="companions/:id" element={<CompanionDetailPage />} />
            <Route path="people" element={<FamilyPage person={person} />} />
            <Route path="house" element={<Suspense fallback={<RouteFallback variant="list" />}><HousePage /></Suspense>} />
            <Route path="people/:id" element={location.search.includes("tab=memories") ? <LegacyProfileMemoriesRedirect selfId={person.id} /> : <PersonProfilePage person={person} onPersonChange={onPersonChange} />} />
            <Route path="storage" element={<StoragePage person={person} />} />
            <Route path="performance" element={<PerformancePage />} />
            <Route path="trace/:turnId" element={<TurnTracePage />} />
            <Route path="updates" element={<UpdatesPage person={person} />} />
            <Route path="repairs" element={<RepairsPage person={person} />} />
            <Route path="activity" element={isGuestRole(person.role) ? <Navigate to="/" replace /> : <Suspense fallback={<RouteFallback variant="list" />}><ActivityPage /></Suspense>} />
            <Route path="made" element={!meetsMinRole(person.role, "adult") ? <Navigate to="/" replace /> : <Suspense fallback={<RouteFallback variant="list" />}><MadePage /></Suspense>} />
            <Route path="setup/review" element={meetsMinRole(person.role, "admin") ? <SetupReviewPage /> : <Navigate to="/" replace />} />
            <Route path="status" element={<StatusPage person={person} />} />
            <Route path="backups" element={<BackupsPage person={person} />} />
            <Route path="commands" element={meetsMinRole(person.role, "adult") ? <CommandsPage person={person} /> : <Navigate to="/settings/assistant/chat" replace />} />
            <Route path="privacy" element={<PrivacyPage />} />
            <Route path="users" element={<UsersPage person={person} />} />
            <Route path="reference/*" element={<ReferencePage person={person} />} />
            <Route path="browser" element={isOwnerOrAdminRole(person.role) || isAdultRole(person.role) ? <Suspense fallback={<RouteFallback variant="list" />}><BrowserPage canCreate={isOwnerOrAdminRole(person.role)} /></Suspense> : <Navigate to="/" replace />} />
            <Route path="wikipedia/*" element={<WikipediaPage person={person} />} />
            <Route path="all-apps" element={<AllAppsPage person={person} />} />
            {/* MEDIA-VIDEOS-01: the Pick up shelf's `/media/<id>` link opens the item in the app that owns its kind. */}
            <Route path="media/:id" element={<MediaLinkRedirect />} />
            {/* ACTIVITY-MERGE-01: the Notifications page is gone; the old URL lands on the one Activity page. */}
            <Route path="notifications" element={<Navigate to="/activity" replace />} />
          <Route path="household" element={<Navigate to="/reminders" replace />} />
          <Route path="household/coming-up" element={<Navigate to="/reminders" replace />} />
            <Route path="reminders" element={<Suspense fallback={<RouteFallback variant="list" />}><RemindersPage /></Suspense>} />
            <Route path="activity/undo" element={isGuestRole(person.role) ? <Navigate to="/" replace /> : <Suspense fallback={<RouteFallback variant="list" />}><UndoHistoryPage /></Suspense>} />
            <Route path="activity/tasks/:id" element={isGuestRole(person.role) ? <Navigate to="/" replace /> : <Suspense fallback={<RouteFallback variant="detail" />}><ErrandTaskPage /></Suspense>} />
            <Route path="reminders/tasks/:id" element={<LegacyTaskRedirect />} />
            <Route path="money" element={isGuestRole(person.role) ? <Navigate to="/" replace /> : <Suspense fallback={<RouteFallback variant="list" />}><MoneyPage /></Suspense>} />
            <Route path="calendar" element={isGuestRole(person.role) ? <Navigate to="/" replace /> : <Suspense fallback={<RouteFallback variant="list" />}><CalendarPage /></Suspense>} />
            <Route path="scheduled" element={<Suspense fallback={<RouteFallback variant="list" />}><ScheduledPage /></Suspense>} />
            <Route path="trackers" element={<Suspense fallback={<RouteFallback variant="list" />}><TrackersPage /></Suspense>} />
            <Route path="trackers/:id" element={<Suspense fallback={<RouteFallback variant="detail" />}><TrackersPage /></Suspense>} />
            <Route path="goals" element={<Suspense fallback={<RouteFallback variant="list" />}><GoalsPage /></Suspense>} />
            <Route path="reminders/coming-up" element={<Navigate to="/reminders" replace />} />
            <Route path="family-calendar" element={<Suspense fallback={<RouteFallback variant="list" />}><FamilyCalendarPage person={person} /></Suspense>} />
            <Route path="notes" element={<Suspense fallback={<RouteFallback variant="list" />}><NotesPage person={person} /></Suspense>} />
            <Route path="memory" element={isGuestRole(person.role) ? <Navigate to="/" replace /> : <Suspense fallback={<RouteFallback variant="list" />}><MemoryPage person={person} /></Suspense>} />
            <Route path="clock" element={<Suspense fallback={<RouteFallback variant="list" />}><ClockPage /></Suspense>} />
            {UiShowcasePage ? <Route path="dev/ui" element={<UiShowcasePage person={person} />} /> : null}
            <Route path="mic-test" element={<MicTestPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </RouterRoutes>
      <ChatShortcutReference />
      </WakeWordPersonContext.Provider>
      </CompanionPaneOpenProvider>
      </AmbientHeaderProvider>
      </AmbientRingProvider>
      </ChatAvailabilityContext.Provider>
    </ChatHeaderDataProvider>
    </TabIdentityProvider>
    </DrawerSectionsContext.Provider>
    </CompanionShellViewer.Provider>
  );
}

function SignedOutRoutes({ onSignedIn }: { onSignedIn: () => void }) {
  return (
    <RouterRoutes>
        <Route path="sign-in" element={<BlankLayout />}>
          <Route index element={<SignInPage onSignedIn={onSignedIn} />} />
        </Route>
        {/* Any other path while signed out lands on the sign-in
            screen, not a blank no-match: nothing renders before someone is
            signed in. */}
        <Route path="*" element={<SignedOutCatchAll />} />
    </RouterRoutes>
  );
}

/** While signed out, remember the requested page for the sign-in redirect. */
function SignedOutCatchAll() {
  const location = useLocation();
  return (
    <Navigate
      to="/sign-in"
      replace
      state={{ from: location.pathname + location.search + location.hash }}
    />
  );
}

/** An already-authenticated visit to /sign-in returns to where it came from. */
function SignedInAtSignInRedirect() {
  const location = useLocation();
  return <Navigate to={pathAfterSignIn(location.state)} replace />;
}

/** Old bookmarks to /companions/:id/edit land on the three-screen flow. */
function CompanionEditRedirect() {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/companions/${encodeURIComponent(id ?? "")}/create`} replace />;
}

export function Routes({ person, onSignedIn, onPersonChange = () => {} }: { person: Roster | null; onSignedIn: () => void; onPersonChange?: () => void | Promise<void> }) {
  return <ThemeProvider>{person === null ? <SignedOutRoutes onSignedIn={onSignedIn} /> : <RoutesInner person={person} onPersonChange={onPersonChange} onSignedOut={onSignedIn} />}</ThemeProvider>;
}
