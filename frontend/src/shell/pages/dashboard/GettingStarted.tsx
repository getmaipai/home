import { i18n } from "@lingui/core";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import type { Roster, SetupChecklistItem } from "@/lib/api";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { setupChecklistCountLine, useSetupChecklist } from "@/shell/useSetupChecklist";

export function openChecklistItems(items: SetupChecklistItem[] | undefined): SetupChecklistItem[] {
  return (Array.isArray(items) ? items : []).filter((item) => !item.done);
}

/** The owner's and admins' unfinished setup steps, every one (SETTINGS-RD-07 moved them here from Settings, System);
 * gone when all are done. Members never reach the checklist read, so they never see this. */
export function GettingStarted({ person }: { person: Roster }) {
  const location = useLocation();
  const { checklist, dismiss, allowed } = useSetupChecklist(person);
  const open = openChecklistItems(checklist.data);
  if (!allowed || open.length === 0) return null;
  const heading = i18n._({ id: "Finish setting up", message: "Finish setting up" });
  return (
    <section aria-label={heading}>
      <Section variant="flat" heading={heading}>
          <p className="text-supporting text-muted-foreground">{setupChecklistCountLine(open.length)}.</p>
          <ItemGroup>
            {open.map((item) => (
              <Item key={item.id} size="sm" role="listitem">
                <ItemContent><ItemTitle>{item.title}</ItemTitle><ItemDescription clamp={false}>{item.reason}</ItemDescription></ItemContent>
                <ItemActions>
                  <Button variant="outline" size="row" nativeButton={false} render={<Link to={item.open.href} state={item.id === "away-access" ? { from: `${location.pathname}${location.search}${location.hash}` } : undefined} />}>{item.open.label}<span className="sr-only"> {item.title}</span></Button>
                  <Button variant="ghost" size="row" disabled={dismiss.isPending} onClick={() => dismiss.mutate(item.id)}>{i18n._({ id: "Not now", message: "Not now" })}<span className="sr-only"> {item.title}</span></Button>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
          {dismiss.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not hide this item. Try again.", message: "Could not hide this item. Try again." })} /> : null}
      </Section>
    </section>
  );
}
