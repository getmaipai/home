import { TelegramLink } from "./TelegramLink";
import { BarkSettings } from "@/apps/settings/BarkSettings";
import { CameraAlertsSettings } from "@/apps/settings/CameraAlertsSettings";
import { i18n } from "@lingui/core";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { settingReason } from "@/lib/settingCopy";
import { easeRowExtras, type EaseValue } from "@/shell/easeRows";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { getIcon } from "@maipai/ui/src/icons";
import { SettingsRenderer } from "@maipai/ui/src/settings/SettingsRenderer";
import type { BeforeChange } from "@maipai/ui/src/settings/SettingRow";
import { Card as KitCard } from "@maipai/ui/src/dashboard/components/ui/card";
import { cardsInTab, resolveHref, visibleCards, type Card, type Section, type SettingsViewer } from "@maipai/ui/src/settings/settingsAudience";
import { minorVisibleSettingKeys } from "@maipai/home-backend/src/wire";
import { SettingsLinks } from "@/shell/pages/settings/SettingsLinks";
import { SettingsView, type SettingsViewProps } from "@/shell/pages/settings/settingsViews";
import { FaceEnrollmentBody, canViewFaceEnrollment } from "@/apps/people/FaceEnrollmentBody";
import { VoiceEnrollmentBody } from "@/apps/people/VoiceEnrollmentBody";
import { scopeValueFor, type KitSettingsKey } from "@/shell/pages/settings/settingsViewer";
import { requestBrowserAlertPermission } from "@/shell/BrowserAlerts";
import { Button } from "@maipai/ui/src/ui/button";
import { WebSearchSettings } from "@/shell/pages/settings/WebSearchSettings";
import { usePlaceAdapter } from "@/shell/pages/settings/placeAdapter";
import { useIncognitoContext } from "@/shell/incognitoContext";
import { ClockCardRenderer } from "@/shell/pages/settings/ClockCardRenderer";
import type { PlaceAdapter } from "@maipai/ui/src/settings/LocationField";
import { ClosedPushCodingSwitches, useClosedPushSettings } from "./ClosedPushSettings";
import { Switch } from "@maipai/ui/src/ui/switch";
import { QuietSavingOffNotice } from "@/shell/pages/settings/QuietSavingOffNotice";

/** SEARXNG-SET-05: the keys the Web search block above the Search cards draws itself, so the cards never repeat them. */
const WEB_SEARCH_BLOCK_KEYS = ["search.searxng_url", "search.web_sources", "search.ddgs_for_minors"];
const MINOR_DDGS_ONLY = ["search.ddgs_for_minors"];
const minorDdgsTitle = () => ({ "household.search": i18n._({ id: "Teens and children", message: "Teens and children" }) });

const ChevronDown = getIcon("chevron-down");

/** The per-key hook the renderer runs before a write: turning browser alerts
 * on first asks the browser for permission (the one thing the old settings
 * field did that was not a plain write). Module level, so its identity is
 * stable. */
export const beforeSettingChange: BeforeChange = async (key, value) => {
  if (key === "notifications.browser.enabled" && value) {
    if (typeof Notification === "undefined" || !("serviceWorker" in navigator)) return i18n._({ id: "This browser cannot show system alerts.", message: "This browser cannot show system alerts." });
    if (!(await requestBrowserAlertPermission(() => Notification.requestPermission(), true))) return i18n._({ id: "Browser permission was not granted, so alerts are off.", message: "Browser permission was not granted, so alerts are off." });
  }
  if (key === "network.hub_port") {
    const port = Number(value);
    return window.confirm(i18n._({ id: "Home will restart after this is saved. Devices will use maipai.local:{port}. Continue?", message: "Home will restart after this is saved. Devices will use maipai.local:{port}. Continue?", values: { port } }))
      ? true
      : i18n._({ id: "No change was made.", message: "No change was made." });
  }
  if (key === "network.lan_exposure") {
    const reach = value === "loopback" ? i18n._({ id: "Only this computer will be able to reach Home.", message: "Only this computer will be able to reach Home." }) : i18n._({ id: "Devices on your home network will be able to reach Home.", message: "Devices on your home network will be able to reach Home." });
    return window.confirm(i18n._({ id: "Home will restart after this is saved. {reach} Continue?", message: "Home will restart after this is saved. {reach} Continue?", values: { reach } }))
      ? true
      : i18n._({ id: "No change was made.", message: "No change was made." });
  }
  return true;
};

/** A card that starts folded (`collapsed` in the area): one row to open it. */
function SettingsFold({ label, startOpen, children }: { label: string; startOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  if (open) return <>{children}</>;
  return (
    <section aria-label={label}>
      <ItemGroup variant="card">
        <Item size="setting" render={<button type="button" aria-expanded={false} onClick={() => setOpen(true)} />}>
          <ItemContent>
            <ItemTitle>{label}</ItemTitle>
          </ItemContent>
          <ItemActions>
            <ChevronDown aria-hidden />
          </ItemActions>
        </Item>
      </ItemGroup>
    </section>
  );
}

/** The Ease of use card: the kit renderer plus summary, lock and way-back data computed from the same values it reads. */
function EaseCardRenderer({ viewingSelf, ...rest }: { viewingSelf: boolean } & Omit<ComponentProps<typeof SettingsRenderer>, "rowExtras">) {
  const queryClient = useQueryClient();
  const values = useQuery({ queryKey: ["settings-values", rest.scopeValue], queryFn: () => api.settingsValues(rest.scopeValue) });
  const resetKeys = (keys: string[]) =>
    // A failed reset leaves the summary line on screen (the refetch shows the truth); it never throws unhandled.
    void Promise.allSettled(keys.map((key) => api.resetSetting(rest.scopeValue, key))).then(() => queryClient.invalidateQueries({ queryKey: ["settings-values", rest.scopeValue] }));
  return <SettingsRenderer {...rest} rowExtras={easeRowExtras((values.data ?? []) as EaseValue[], viewingSelf, resetKeys)} />;
}

/** The per-job model keys name a `models.<job>` option list. Home has no list of those models to offer, so the choices are the
 * ones every job takes (the hub works it out, or Off where the key allows it); a model already chosen by id stays listed by the row. */
function modelOptions(): Record<string, { value: string; label: string }[]> {
  const automatic = { value: "auto", label: i18n._({ id: "Automatic", message: "Automatic" }) };
  const off = { value: "off", label: i18n._({ id: "Off", message: "Off" }) };
  return Object.fromEntries(["router", "embed", "rerank", "judge", "stt", "turn_signal"].map((job) => [`models.${job}`, job === "stt" ? [automatic, off] : [automatic]]));
}

/** The Coding tab's terminal row: the kit renderer plus the hold the hub reports. A child or teen's switch is a guardian's to set, so the hub marks the row
 * held for them (`locked`); the kit row then draws it disabled with who sets it, or why it reads off. An adult's own switch carries no hold. */
function CodingTerminalRenderer(rest: Omit<ComponentProps<typeof SettingsRenderer>, "rowExtras">) {
  const values = useQuery({ queryKey: ["settings-values", rest.scopeValue], queryFn: () => api.settingsValues(rest.scopeValue) });
  const row = ((values.data ?? []) as Array<{ key: string; locked?: boolean; reason?: string }>).find((value) => value.key === "coding.person.terminal");
  const held = row?.locked === true
    ? { "coding.person.terminal": { lockedReason: row.reason ? settingReason(row.reason) : i18n._({ id: "Set by a guardian", message: "Set by a guardian" }) } }
    : undefined;
  return <SettingsRenderer {...rest} rowExtras={held} />;
}

function keysCard(card: Card, viewer: SettingsViewer, props: SectionContentProps, returnPath: string, places: Record<"household" | "person", PlaceAdapter>) {
  const group = card.group!;
  const scope = card.scope!;
  const title = card.label;
  const allowed = minorVisibleSettingKeys(viewer.band);
  const ownsWebSearch = props.section.id === "ai-media" && group === "household.search";
  const rendererProps = {
    scope,
    scopeValue: scopeValueFor(scope, props.person.id),
    honouredBy: "home",
    only: [group],
    // The person.coding group also holds the limits an admin sets for a person (sessions, tokens, hosts, keys); this card draws the terminal switch only.
    includeKeys: group === "person.coding" ? ["coding.person.terminal"] : ownsWebSearch ? props.registry.filter((k) => k.lives_in === group && !WEB_SEARCH_BLOCK_KEYS.includes(k.key)).map((k) => k.key) : allowed ? [...allowed, ...(props.packageKeys ?? [])] : undefined,
    places: scope === "device" ? undefined : places[scope],
    titleOverrides: { [group]: ownsWebSearch ? i18n._({ id: "Web search rules", message: "Web search rules" }) : title },
    beforeChange: beforeSettingChange,
    focusKey: props.focusKey,
    // HOME-04: a teen's morning brief is a guardian's switch; the hub lists it only on a teen's own page, shown and held.
    rowExtras: group === "person.notify_brief" ? { "brief.teen.enabled": { lockedReason: i18n._({ id: "Set by a guardian", message: "Set by a guardian" }) } } : undefined,
    matrix: card.matrix,
    optionsFrom: modelOptions(),
    includeExpert: (props.section.id === "system" && (props.tab === "network" || props.tab === "developer")) || (props.section.id === "privacy-memory" && props.tab === "advanced"),
  };
  const renderer = group === "person.coding" ? <CodingTerminalRenderer {...rendererProps} /> : group === "profile.ease" || group === "profile.ease_reading" ? <EaseCardRenderer viewingSelf={viewer.selfId === props.person.id} {...rendererProps} /> : group === "person.clock" ? <ClockCardRenderer {...rendererProps} /> : <SettingsRenderer {...rendererProps} />;
  if (props.section.id === "system" && props.tab === "network") return <>{renderer}{group === "household.network" && (viewer.role === "owner" || viewer.role === "admin") ? <Button asChild variant="outline"><Link to="/setup/away" state={{ from: returnPath }}>{i18n._({ id: "Set up away access", message: "Set up away access" })}</Link></Button> : null}</>;
  if (!card.collapsed) return renderer;
  const focused = props.focusKey !== undefined && props.registry.some((k) => k.key === props.focusKey && k.lives_in === group && k.scope === scope);
  return (
    <SettingsFold label={card.label} startOpen={focused}>
      {renderer}
    </SettingsFold>
  );
}

export interface SectionContentProps extends SettingsViewProps {
  section: Section;
  viewer: SettingsViewer;
  /** The registry as this viewer's pages may draw it (see visibleRegistry). */
  registry: readonly KitSettingsKey[];
  /** The keys a package settings area draws (see packageAreaKeySet): the person's own, so a minor sees them too. */
  packageKeys?: ReadonlySet<string>;
  focusKey?: string;
  tab?: string;
}

/** One open section: its lead view, its cards in the area's order (a card
 * is a registry group at a scope, or a set of link rows), its trail view.
 * A view section is the view alone. */
export function SettingsSectionContent(props: SectionContentProps) {
  const { section, viewer, registry, person, onPersonChange } = props;
  const location = useLocation();
  const returnPath = `${location.pathname}${location.search}${location.hash}`;
  const viewProps = { person, onPersonChange, tab: props.tab };
  // The place calls (search, save, rename) are made only on a page that draws a location row, and not at all in Incognito.
  const { on: incognito } = useIncognitoContext();
  const closedPushAllowed = ["owner", "admin", "adult"].includes(viewer.role);
  const closedPush = useClosedPushSettings(person.id, closedPushAllowed);
  const drawsPlaces = section.kind === "keys" && (section.cards ?? []).some((card) => registry.some((k) => k.selector === ("location" as string) && k.lives_in === card.group && k.scope === card.scope));
  const places = { household: usePlaceAdapter("household", { enabled: drawsPlaces, incognito }), person: usePlaceAdapter("person", { enabled: drawsPlaces, incognito }) };
  const tabView = section.tabs?.find((item) => item.id === props.tab)?.view;
  if (section.kind === "view") return <>{tabView ? <SettingsView view={tabView} {...viewProps} /> : section.view ? <SettingsView view={section.view} {...viewProps} /> : null}</>;
  // Web search belongs to the Search tab only; the Reference library tab shows its own page and nothing of web search.
  const webSearchBlock = section.id === "ai-media" && section.cards?.some((card) => card.group === "household.search") === true && !tabView && (viewer.role === "owner" || viewer.role === "admin");
  return (
    <div className="flex min-w-0 flex-col gap-14">
      {webSearchBlock ? <WebSearchSettings minorsControl={<SettingsRenderer scope="household" scopeValue={scopeValueFor("household", props.person.id)} honouredBy="home" only={["household.search"]} includeKeys={MINOR_DDGS_ONLY} titleOverrides={minorDdgsTitle()} beforeChange={beforeSettingChange} focusKey={props.focusKey} />} /> : null}
      {tabView ? <SettingsView view={tabView} {...viewProps} /> : null}
      {section.lead_view ? <SettingsView view={section.lead_view} {...viewProps} /> : null}
      {cardsInTab(visibleCards(section, viewer, registry, "home"), props.tab).map((card) => {
        // The face card inside `account.data` already draws this group's one
        // key (the enrollment sounds switch); a second card would repeat it.
        // Chat's own Settings tab on the Models page draws the chat pause (AiModelsPage `featureSettings`), so the Models tab does not repeat it.
        if (section.id === "ai-media" && card.group === "household.chat_pause") return null;
        if (section.id === "account" && card.group === "person.profile") return null;
        // Same for the voice page: its lead view (account.voice) is the one dropdown bound to tts.voice_id, so the
        // registry row for that key is not drawn here (the key stays in the registry for other surfaces).
        if (section.id === "assistant" && card.group === "person.voice") return null;
        // Voice recognition owns person.voice_print.enrollment in its body; do not show its registry row again.
        if (section.id === "account" && card.group === "person.voice_print") return null;
        if (section.id === "privacy-memory" && card.group === "person.voice_print") return canViewFaceEnrollment(person, person) ? <KitCard key={`${card.scope}:${card.group}`}><VoiceEnrollmentBody profile={person} viewer={person} /></KitCard> : null;
        if (section.id === "assistant" && card.group === "device.voice") return <div key={`${card.scope}:${card.group}`}>{keysCard(card, viewer, props, returnPath, places)}</div>;
        if (card.view) return <SettingsView key={`${card.scope}:${card.group ?? card.label}`} view={card.view} card={card} {...viewProps} />;
        if (card.links) return <SettingsLinks key={card.label} label={card.label} links={card.links.map((link) => ({ label: link.label, href: resolveHref(link.href, viewer) }))} />;
        return <div key={`${card.scope}:${card.group}`}>
          {incognito && drawsPlaces ? <p className="text-sm text-muted-foreground">{i18n._({ id: "Incognito is on, so places cannot be added or renamed until you turn it off.", message: "Incognito is on, so places cannot be added or renamed until you turn it off." })}</p> : null}
{keysCard(card, viewer, props, returnPath, places)}{card.group === "person.notifications" && viewer.selfId === person.id ? <><ItemGroup variant="card">{["owner", "admin", "adult"].includes(viewer.role) ? <Item size="setting"><ItemContent><ItemTitle>{i18n._({ id: "Alert me when MaiPai is closed", message: "Alert me when MaiPai is closed" })}</ItemTitle><ItemDescription clamp={false}>{i18n._({ id: "Sends a short 'something is waiting' alert through your browser maker's push service. It carries no names or message text.", message: "Sends a short 'something is waiting' alert through your browser maker's push service. It carries no names or message text." })}</ItemDescription>{closedPush.message ? <ItemDescription clamp={false} role="status">{closedPush.message}</ItemDescription> : null}</ItemContent><Switch aria-label={i18n._({ id: "Alert me when MaiPai is closed", message: "Alert me when MaiPai is closed" })} checked={closedPush.enabled} disabled={closedPush.busy} onCheckedChange={() => void closedPush.toggle()} /></Item> : null}{["owner", "admin", "adult"].includes(viewer.role) ? <ClosedPushCodingSwitches personId={person.id} /> : null}</ItemGroup><CameraAlertsSettings role={viewer.role} /></> : null}{card.group === "person.telegram" && viewer.selfId === person.id ? <TelegramLink /> : null}{card.group === "person.notify_bark" && viewer.selfId === person.id ? <BarkSettings personId={person.id} canSetServer={viewer.role === "owner" || viewer.role === "admin"} /> : null}</div>;
      })}
      {section.trail_view && (section.view_tab === undefined || section.view_tab === props.tab) ? <SettingsView view={section.trail_view} {...viewProps} /> : null}
      {section.id === "privacy-memory" && props.tab === "memories" ? <><SettingsRenderer scope="person" scopeValue={`person:${person.id}`} honouredBy="home" only={["person.memory"]} includeKeys={["memory.learn_from_chats", "chat.talk_preferences"]} titleOverrides={{ "person.memory": i18n._({ id: "Memory", message: "Memory" }) }} beforeChange={beforeSettingChange} /><QuietSavingOffNotice />{canViewFaceEnrollment(person, person) ? <KitCard><FaceEnrollmentBody profile={person} viewer={person} /></KitCard> : null}</> : null}
    </div>
  );
}
