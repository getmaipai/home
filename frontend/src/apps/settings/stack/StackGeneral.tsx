// STACK-MENU-SYNC-01: Settings, Stack, General. The one tab with no twin in the Stack's own menu: which Stack Home is connected to, whether it
// answers, its version, and the Manage buttons. Everything shown is read from the Stack on each visit (`/api/ai/stack/general`, which reads the
// Stack's /healthz and /stack/v1/health); Home keeps no copy. A Stack that does not answer is the shared status card with the Stack's own sentence.
import { i18n } from "@lingui/core";
import { type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { Button } from "@maipai/ui/src/ui/button";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { stackAdminButton, stackAdminHelp, useStackAdminLink } from "@/apps/settings/StackAdminLink";
import { healthLine } from "@maipai/ui/src/stack/StackHealthPage";
import { StackHealthPanel } from "@/apps/settings/stack/StackHealthPanel";
import { StackUsage } from "@/apps/settings/stack/StackUsage";
import { readStackGeneral, STACK_GENERAL_KEY, stackDownProps } from "@/apps/settings/stack/StackDown";
import type { SettingsViewProps } from "@/shell/pages/settings/settingsViews";

const NOT_ADULT = "Only an adult admin can manage the Stack.";

export function StackGeneral({ person }: SettingsViewProps) {
  const allowed = person.role === "owner" || person.role === "admin";
  const general = useQuery({ queryKey: STACK_GENERAL_KEY, queryFn: readStackGeneral, enabled: allowed, refetchInterval: 15_000 });
  const link = useStackAdminLink();
  const checkNow = () => void general.refetch();
  const wrap = (children: ReactNode) => <div className="flex min-w-0 flex-col gap-4" data-testid="stack-general">{children}</div>;
  if (!allowed) return wrap(<StatusCard kind="info" textStyle="status" title={i18n._({ id: NOT_ADULT, message: NOT_ADULT })} />);
  if (general.isError) return wrap(<StatusCard {...stackDownProps({ reason: null, error: general.error, onCheck: checkNow })} />);
  if (!general.data) return null;
  const data = general.data;
  const where = data.where === "this_computer"
    ? i18n._({ id: "This computer", message: "This computer" })
    : i18n._({ id: "Another computer, over your home network or tailnet", message: "Another computer, over your home network or tailnet" });
  return wrap(
    <>
      {!data.reachable
        ? <StatusCard {...stackDownProps({ reason: data.reason, onCheck: checkNow })} />
        : data.problems
          ? <StatusCard kind={data.critical ? "problem" : "attention"} textStyle="status" title={i18n._({ id: "The Stack is running: {line}", message: "The Stack is running: {line}", values: { line: healthLine({ critical: data.critical ?? 0, needs: data.problems }) } })} line={i18n._({ id: "What each one is, and how to fix it, is listed below.", message: "What each one is, and how to fix it, is listed below." })} />
          : <StatusCard kind="done" textStyle="status" title={i18n._({ id: "The Stack is running", message: "The Stack is running" })} />}
      {data.reachable && (data.problems || data.info) ? <StackHealthPanel /> : null}
      <ItemGroup variant="card">
        <Item size="setting">
          <ItemContent>
            <ItemTitle>{i18n._({ id: "Where it runs", message: "Where it runs" })}</ItemTitle>
            <ItemDescription clamp={false}>{where}</ItemDescription>
          </ItemContent>
        </Item>
        <Item size="setting">
          <ItemContent>
            <ItemTitle>{i18n._({ id: "Stack version", message: "Stack version" })}</ItemTitle>
            <ItemDescription clamp={false}>{data.version ?? i18n._({ id: "Not known while it is not answering", message: "Not known while it is not answering" })}</ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
      {data.reachable ? <StackUsage /> : null}
      <section aria-label={i18n._({ id: "Manage", message: "Manage" })} className="flex flex-col gap-2">
        {stackAdminHelp(link)}
        <div className="flex flex-wrap items-center gap-2">
          {stackAdminButton(link.href)}
          <Button type="button" variant="outline" size="sm" disabled={general.isFetching} onClick={checkNow}>{i18n._({ id: "Check now", message: "Check now" })}</Button>
        </div>
      </section>
    </>,
  );
}
