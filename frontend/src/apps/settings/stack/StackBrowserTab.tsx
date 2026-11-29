// HOME-BROWSER-01: the Hosted browser screen of Settings, Stack, Models. The Stack owns the page (`StackBrowserPage` in `@maipai/ui`) and the
// browser; Home mounts the page over its forwarder and relay and draws the screen's title and question from the shared menu (`screens.json`).
// The tab itself is already admin-only (the Stack section's gate).
import { useMemo } from "react";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { StackBrowserPage } from "@maipai/ui/src/stack/StackBrowserPage";
import { screenLabel, screenQuestion, STACK_SCREENS } from "@/apps/settings/stack/stackScreens";
import { createHomeBrowserClient } from "@/lib/stackBrowserClient";

export function StackBrowserTab() {
  // One client per mounted page: the shared page keeps one cache per client object.
  const client = useMemo(() => createHomeBrowserClient(), []);
  const screen = STACK_SCREENS.find((entry) => entry.id === "browser");
  return (
    <section className="flex min-w-0 flex-col gap-4" data-testid="stack-browser-tab">
      {screen ? (
        <ItemGroup variant="card">
          <Item size="setting">
            <ItemContent>
              <ItemTitle>{screenLabel(screen)}</ItemTitle>
              <ItemDescription clamp={false}>{screenQuestion(screen)}</ItemDescription>
            </ItemContent>
          </Item>
        </ItemGroup>
      ) : null}
      <StackBrowserPage client={client} />
    </section>
  );
}
