// HOME-BROWSER-04: the Browser app. The Stack owns the page (`StackBrowserPage` in `@maipai/ui`) and the browser; Home mounts it over its forwarder
// and relay (frontend/src/lib/stackBrowserClient.ts). The hub's gate (an adult owner or admin, on a person's own written screen) is unchanged and
// refuses anyone else; Routes only keeps the app out of the menu for people it would refuse.
import { i18n } from "@lingui/core";
import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { Page } from "@maipai/ui/src/primitives/Page";
import { StackBrowserPage } from "@maipai/ui/src/stack/StackBrowserPage";
import { createHomeBrowserClient } from "@/lib/stackBrowserClient";

/** A new session opens here instead of a white `about:blank`. A search page that sets no cookie of its own and needs no sign-in. */
export const BROWSER_START_ADDRESS = "https://duckduckgo.com/";

/** `canCreate` is false for an adult who is not an owner or admin: they watch and approve the sessions Home recorded as theirs, and cannot start one. `?session=<id>` (a "needs you" alert link) shows that session first. */
export function BrowserPage({ canCreate = true }: { canCreate?: boolean } = {}) {
  const [params] = useSearchParams();
  const focus = params.get("session");
  // One client per mounted page: the shared page keeps one cache per client object.
  const client = useMemo(() => createHomeBrowserClient(), []);
  return (
    <Page title={i18n._({ id: "Browser", message: "Browser" })} hideTitle>
      {/* eslint-disable-next-line shadcn/no-arbitrary-values -- the shell scrolls as a document, so a full-height page needs the viewport minus the shell's own header and padding; no scale token expresses that (same exemption as ClockPage) */}
      <main className="flex h-[calc(100dvh-6.5rem)] min-h-[24rem] flex-col p-2 max-md:h-[calc(100dvh-11rem)]" data-testid="browser-app">
        <StackBrowserPage client={client} startAddress={BROWSER_START_ADDRESS} canCreate={canCreate} focusSession={focus && /^[a-z0-9][a-z0-9-]{5,39}$/.test(focus) ? focus : null} />
      </main>
    </Page>
  );
}
