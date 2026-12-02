// STACK-RELAY-01: the Stack screens Home draws with no panel of its own. Home draws any screen in `spec/stack/screens.json` that has a kit page
// registered here, over the generic relay (`lib/stackRelayClient.ts`); there is no per-feature panel, route or forwarder. Copies how Models mounts
// `StackModelsPage` over a `StackClient`, minus the dedicated forwarder. A new Stack page is one line in `KIT_PAGES` plus its client part in the relay client.
import { useMemo, type ComponentType } from "react";
import type { StackClient } from "@maipai/ui/src/stack/StackClient";
import { StackNotificationsPage } from "@maipai/ui/src/stack/StackNotificationsPage";
import { createHomeRelayClient, RELAY_CLIENT_PARTS } from "@/lib/stackRelayClient";
import { __registerRelayDraws, PANEL_SCREENS, screenLabel, STACK_SCREENS, type StackScreen } from "@/apps/settings/stack/stackScreens";

type KitPage = ComponentType<{ client: StackClient; mode?: "stack" | "home" }>;
/** Kit page name (the `kit` field of screens.json) to its component and the `StackClient` parts it reads. */
const KIT_PAGES: Record<string, { page: KitPage; parts: ReadonlyArray<keyof StackClient>; home?: boolean }> = {
  StackNotificationsPage: { page: StackNotificationsPage as KitPage, parts: ["notifications"], home: true },
};

/** Screens of one tab that Home draws through the relay. */
export function relayScreensOf(tab: string): StackScreen[] {
  return STACK_SCREENS.filter((screen) => screen.tab === tab && screen.kit !== null && !PANEL_SCREENS.has(screen.id) && isRelayScreen(screen));
}
export const isRelayScreen = (screen: StackScreen): boolean => {
  const entry = screen.kit ? KIT_PAGES[screen.kit] : undefined;
  return !!entry && entry.parts.every((part) => !!RELAY_CLIENT_PARTS[part]);
};

__registerRelayDraws((id) => { const screen = STACK_SCREENS.find((s) => s.id === id); return !!screen && !PANEL_SCREENS.has(id) && isRelayScreen(screen); });

function RelayScreen({ screen }: { screen: StackScreen }) {
  const entry = KIT_PAGES[screen.kit!]!;
  const client = useMemo(() => createHomeRelayClient(entry.parts), [entry]);
  const Page = entry.page;
  return <section className="flex min-w-0 flex-col gap-3" data-testid={`stack-screen-${screen.id}`} aria-label={screenLabel(screen)}><Page client={client} {...(entry.home ? { mode: "home" as const } : {})} /></section>;
}

export function StackRelayScreens({ tab }: { tab: string }) {
  const screens = relayScreensOf(tab);
  if (screens.length === 0) return null;
  return <>{screens.map((screen) => <RelayScreen key={screen.id} screen={screen} />)}</>;
}
