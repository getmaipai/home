// HOME-BROWSER-04: the Browser app. The Stack owns the page (`StackBrowserPage` in `@maipai/ui`) and the browser; Home mounts it over its forwarder
// and relay (frontend/src/lib/stackBrowserClient.ts). The hub's gate (an adult owner or admin, on a person's own written screen) is unchanged and
// refuses anyone else; Routes only keeps the app out of the menu for people it would refuse.
import { i18n } from "@lingui/core";
import { useMemo } from "react";
import { Page } from "@maipai/ui/src/primitives/Page";
import { StackBrowserPage } from "@maipai/ui/src/stack/StackBrowserPage";
import { createHomeBrowserClient } from "@/lib/stackBrowserClient";

/** A new session opens here instead of a white `about:blank`. A search page that sets no cookie of its own and needs no sign-in. */
export const BROWSER_START_ADDRESS = "https://duckduckgo.com/";

export function BrowserPage() {
  // One client per mounted page: the shared page keeps one cache per client object.
  const client = useMemo(() => createHomeBrowserClient(), []);
  return (
    <Page title={i18n._({ id: "Browser", message: "Browser" })} hideTitle>
      {/* eslint-disable-next-line shadcn/no-arbitrary-values -- the shell scrolls as a document, so a full-height page needs the viewport minus the shell's own header and padding; no scale token expresses that (same exemption as ClockPage) */}
      <main className="flex h-[calc(100dvh-6.5rem)] min-h-[24rem] flex-col p-2 max-md:h-[calc(100dvh-11rem)]" data-testid="browser-app">
        <StackBrowserPage client={client} startAddress={BROWSER_START_ADDRESS} />
      </main>
    </Page>
  );
}
