import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Progress, ProgressLabel, ProgressValue } from "@maipai/ui/src/dashboard/components/ui/progress";
import { Chart } from "@maipai/ui/src/elements/chart";
import type { Roster } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { agentName, useAccountStatus, whereLabel } from "@/apps/settings/AgentAccounts";
import { Stack } from "@/apps/code/layout";
import { OutsideSends } from "@/apps/settings/OutsideTrail";
import { AGENT_ACCOUNTS } from "@/apps/settings/agentList";
import { codingAccountsApi, type AccountLimits, type UsageSummary } from "@/apps/settings/codingAccountsApi";

const t = (message: string, values?: Record<string, string>) => i18n._({ id: message, message, values });

/** 842000 reads "842k", 1240000 reads "1.2M": tokens are a size, not a count to the unit. */
function tokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
  return String(count);
}

function delta(now: number, before: number): string | undefined {
  if (before <= 0) return undefined;
  const change = Math.round(((now - before) / before) * 100);
  return `${change > 0 ? "+" : change < 0 ? "-" : ""}${Math.abs(change)}%`;
}

/** Monday 00:00, local time, of the week holding `now`, moved by `days`. */
function weekStart(now: Date, days = 0): Date {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7) + days);
  return start;
}

/** One answer per day of this week that has begun, and one for all of last week. */
async function weekUsage(now: Date): Promise<{ days: UsageSummary[]; last: UsageSummary }> {
  const monday = weekStart(now);
  const day = (n: number) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + n);
  const until = (next: Date) => new Date(next.getTime() - 1);
  const begun = ((now.getDay() + 6) % 7) + 1;
  const [last, ...days] = await Promise.all([
    codingAccountsApi.usage(weekStart(now, -7), until(monday)),
    ...Array.from({ length: begun }, (_, n) => codingAccountsApi.usage(day(n), until(day(n + 1)))),
  ]);
  return { days, last: last! };
}

const tokensOf = (summary: UsageSummary, agent: string): number => {
  const row = summary.agents.find((a) => a.agent === agent);
  return row ? row.input_tokens + row.output_tokens : 0;
};

interface Meter { key: string; label: string; percent: number; resets: string | null }

/** The limits the agent reported about itself; an agent that reported none has no meter. */
function meters(agent: string, limits: AccountLimits | undefined): Meter[] {
  const windowName = (minutes: number | null): string => minutes === 300 ? t("5-hour window") : minutes === 10_080 ? t("Weekly limit") : t("Limit");
  if (agent === "claude_code") {
    const own = limits?.claude_code;
    return [
      ...(own?.five_hour ? [{ key: "five_hour", label: windowName(300), percent: own.five_hour.used_percent, resets: own.five_hour.resets_at }] : []),
      ...(own?.seven_day ? [{ key: "seven_day", label: windowName(10_080), percent: own.seven_day.used_percent, resets: own.seven_day.resets_at }] : []),
    ];
  }
  if (agent !== "codex") return [];
  return (limits?.codex?.windows ?? []).map((w, index) => ({ key: String(index), label: windowName(w.window_minutes), percent: w.used_percent, resets: w.resets_at }));
}

const when = (iso: string): string => formatTime(iso, { weekday: "short" });

/** Settings > Usage: tokens, cost and limit meters per agent for the week, as the hub recorded them. A meter appears only where the agent reports a limit. */
export function AgentUsageSettings({ person }: { person: Pick<Roster, "id" | "display_name"> }) {
  const status = useAccountStatus(person.id);
  const usage = useQuery({ queryKey: ["coding-usage", person.id], queryFn: () => weekUsage(new Date()), retry: false });
  const limits = useQuery({ queryKey: ["coding-limits", person.id], queryFn: codingAccountsApi.limits, retry: false });
  return (
    <Stack data-slot="agent-usage">
      <p className="text-supporting text-muted-foreground">{t("What each coding agent used this week. A meter shows only where the agent reports a limit.")}</p>
      {usage.isError ? <p role="status" className="text-supporting text-muted-foreground">{t("Could not load your usage. Check that Home is running, then reopen this page.")}</p> : null}
      {usage.isPending ? <p className="text-supporting text-muted-foreground">{t("Loading.")}</p> : null}
        {usage.data ? AGENT_ACCOUNTS.map((account) => {
          const name = agentName(account);
          const daily = Array.from({ length: 7 }, (_, n) => usage.data.days[n] ? tokensOf(usage.data.days[n], account.usageId) : 0);
          const total = daily.reduce((sum, day) => sum + day, 0);
          const before = tokensOf(usage.data.last, account.usageId);
          const costs = usage.data.days.flatMap((d) => d.agents.filter((a) => a.agent === account.usageId && a.cost_usd !== null).map((a) => a.cost_usd!));
          const state = status.data?.agents.find((a) => a.id === account.statusId)?.state;
          const setup = (state === "not_set_up" || state === "not_installed") && total === 0 && before === 0;
          return (
            <Card key={account.id} size="sm" data-agent={account.id} aria-label={name} role="region">
              <CardHeader>
                <CardTitle>{name}</CardTitle>
                <CardDescription>{whereLabel(account.where)}</CardDescription>
              </CardHeader>
              <CardContent><Stack>
              {setup
                    ? <p className="text-supporting text-muted-foreground">{t("Not set up, so there is no usage yet.")} <Link className="underline" to="/settings/agent-accounts">{t("Open Accounts")}</Link></p>
                    : <>
                      <Chart label={t("This week")} value={t("{count} tokens", { count: tokens(total) })} delta={delta(total, before)} points={daily} visibleCount={daily.length} variant="bars" upIsGood={false} width="fill" labelFace="ui" />
                      {costs.length ? <p className="text-supporting text-muted-foreground tabular-nums">{t("Cost this week at API prices: ${amount}", { amount: costs.reduce((sum, c) => sum + c, 0).toFixed(2) })}</p> : null}
                      {meters(account.usageId, limits.data).map((limit) => (
                        <Progress key={limit.key} value={limit.percent} aria-label={`${name} ${limit.label}`}>
                          <ProgressLabel>{limit.label}</ProgressLabel>
                          <ProgressValue>{() => limit.resets ? `${Math.round(limit.percent)}% · ${t("resets {when}", { when: when(limit.resets) })}` : `${Math.round(limit.percent)}%`}</ProgressValue>
                        </Progress>
                      ))}
                    </>}
              </Stack></CardContent>
            </Card>
          );
        }) : null}
      <OutsideSends />
    </Stack>
  );
}
