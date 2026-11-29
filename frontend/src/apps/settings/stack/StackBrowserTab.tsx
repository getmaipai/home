// HOME-BROWSER-01 / HOME-BROWSER-04: the Hosted browser entry of Settings, Stack, Models. The browser itself is the Browser app (`/browser`,
// shell/pages/BrowserPage.tsx); this screen is only the Stack's title and question and a link to the app. The tab is already admin-only.
import { i18n } from "@lingui/core";
import { Link } from "react-router-dom";
import { Button } from "@maipai/ui/src/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { screenLabel, screenQuestion, STACK_SCREENS } from "@/apps/settings/stack/stackScreens";

export function StackBrowserTab() {
  const screen = STACK_SCREENS.find((entry) => entry.id === "browser");
  if (!screen) return null;
  return (
    <section className="flex min-w-0 flex-col gap-4" data-testid="stack-browser-tab">
      <ItemGroup variant="card">
        <Item size="setting">
          <ItemContent>
            <ItemTitle>{screenLabel(screen)}</ItemTitle>
            <ItemDescription clamp={false}>{screenQuestion(screen)}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button asChild variant="outline"><Link to="/browser">{i18n._({ id: "Open the Browser app", message: "Open the Browser app" })}</Link></Button>
          </ItemActions>
        </Item>
      </ItemGroup>
    </section>
  );
}
