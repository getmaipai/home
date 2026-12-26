import { i18n } from "@lingui/core";
import { Link } from "react-router-dom";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Progress, ProgressLabel, ProgressValue } from "@maipai/ui/src/dashboard/components/ui/progress";
import { Chart } from "@maipai/ui/src/elements/chart";
import type { Roster } from "@/lib/api";
import { agentName, whereLabel } from "@/apps/settings/AgentAccounts";
import { Stack } from "@/apps/code/layout";
import { AGENT_ACCOUNTS, AGENT_USAGE, weekTokens } from "@/apps/settings/agentAccountsFixture";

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

/** Settings > Usage: tokens, cost and limit meters per agent for the week. Phase 1 draws fixture numbers. A meter appears only where the agent reports a limit. */
export function AgentUsageSettings(_props: { person: Pick<Roster, "id" | "display_name"> }) {
  return (
    <Stack data-slot="agent-usage">
      <p className="text-supporting text-muted-foreground">{t("What each coding agent used this week. A meter shows only where the agent reports a limit.")}</p>
        {AGENT_USAGE.map((usage) => {
          const account = AGENT_ACCOUNTS.find((candidate) => candidate.id === usage.id)!;
          const name = agentName(account);
          const total = weekTokens(usage);
          return (
            <Card key={usage.id} size="sm" data-agent={usage.id} aria-label={name} role="region">
              <CardHeader>
                <CardTitle>{name}</CardTitle>
                <CardDescription>{whereLabel(account.where)}</CardDescription>
              </CardHeader>
              <CardContent><Stack>
              {account.status === "setup"
                    ? <p className="text-supporting text-muted-foreground">{t("Not set up, so there is no usage yet.")} <Link className="underline" to="/settings/agent-accounts">{t("Open Accounts")}</Link></p>
                    : <>
                      <Chart label={t("This week")} value={t("{count} tokens", { count: tokens(total) })} delta={delta(total, usage.lastWeekTokens)} points={usage.daily} visibleCount={usage.daily.length} variant="bars" upIsGood={false} width="fill" labelFace="ui" />
                      {usage.costUsd !== undefined ? <p className="text-supporting text-muted-foreground tabular-nums">{t("Cost this week at API prices: ${amount}", { amount: usage.costUsd.toFixed(2) })}</p> : null}
                      {usage.limits.map((limit) => (
                        <Progress key={limit.label} value={limit.percent} aria-label={`${name} ${t(limit.label)}`}>
                          <ProgressLabel>{t(limit.label)}</ProgressLabel>
                          <ProgressValue>{() => `${limit.percent}% · ${t("resets {when}", { when: limit.resets })}`}</ProgressValue>
                        </Progress>
                      ))}
                    </>}
              </Stack></CardContent>
            </Card>
          );
        })}
    </Stack>
  );
}
