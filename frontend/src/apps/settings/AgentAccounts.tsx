import { i18n } from "@lingui/core";
import { Fragment } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { getIcon } from "@maipai/ui/src/icons";
import type { Roster } from "@/lib/api";
import { AGENT_ACCOUNTS, type AgentAccount } from "@/apps/settings/agentList";
import { codingAccountsApi, type AgentState } from "@/apps/settings/codingAccountsApi";

const t = (message: string, values?: Record<string, string>) => i18n._({ id: message, message, values });

/** Plain labels for the agent names and where each one runs. Names are product names, shown as words only (TRADEMARKS.md). */
export const agentName = (account: Pick<AgentAccount, "id" | "name">): string => t(account.name);
export const whereLabel = (where: AgentAccount["where"]): string =>
  where === "home" ? t("Runs in your home") : where === "anthropic" ? t("Runs on Anthropic") : t("Runs on OpenAI");

type ShownState = AgentState | "checking";

function statusLabel(account: AgentAccount, state: ShownState): string {
  if (!account.statusId) return t("Ready");
  if (state === "ready") return t("Connected");
  if (state === "not_set_up") return t("Set up");
  if (state === "not_installed") return t("Not installed");
  return state === "checking" ? t("Loading.") : t("Not checked");
}

function line(account: AgentAccount, state: ShownState): string {
  if (account.id === "local") return t("Runs on a model in your home. No account needed.");
  if (account.id === "claude-code") return state === "ready"
    ? t("Uses the Claude Code sign-in. Home never holds the token.")
    : t("Uses the sign-in on that computer. Sign in to Claude Code there and it shows up here. Home never holds the token.");
  if (account.id === "codex") return state === "ready"
    ? t("Uses your ChatGPT sign-in. Home never holds the token.")
    : t("Uses your ChatGPT sign-in on that computer. Sign in to Codex there and it shows up here. Home never holds the token.");
  return t("Pay per token with your own key, run through the same coding tools.");
}

export const useAccountStatus = (personId: string) => useQuery({ queryKey: ["coding-accounts", personId], queryFn: codingAccountsApi.status, retry: false });

/** Settings > Accounts: the coding agents a person can hand work to, with the state the hub reports. No credential is read, stored or typed here. */
export function AgentAccountsSettings({ person }: { person: Pick<Roster, "id" | "display_name"> }) {
  const status = useAccountStatus(person.id);
  return (
    <section aria-label={t("Coding agents for {name}", { name: person.display_name })} className="flex flex-col gap-3">
      <p className="text-supporting text-muted-foreground">{t("Agents you can hand coding work to. Local coder stays in your home. The others send that work to Anthropic or OpenAI.")}</p>
      {status.isError ? <p role="status" className="text-supporting text-muted-foreground">{t("Could not load your accounts. Check that Home is running, then reopen this page.")}</p> : null}
      <ItemGroup variant="card">
        {AGENT_ACCOUNTS.map((account, index) => {
          const Icon = getIcon(account.glyph);
          const state: ShownState = status.data?.agents.find((a) => a.id === account.statusId)?.state ?? (status.isPending ? "checking" : "not_checked");
          const on = !account.statusId || state === "ready";
          return (
            <Fragment key={account.id}>
              {index > 0 ? <ItemSeparator variant="inset" /> : null}
              <Item size="setting" data-agent={account.id}>
                <ItemMedia variant="icon"><Icon aria-hidden="true" /></ItemMedia>
                <ItemContent>
                  <ItemTitle>{agentName(account)}</ItemTitle>
                  <ItemDescription clamp={false}>{line(account, state)}</ItemDescription>
                  <ItemDescription clamp={false}>{whereLabel(account.where)}</ItemDescription>
                  {account.id === "claude-api" && state !== "ready" ? <ItemDescription clamp={false}>{t("Adding a key is not available yet.")}</ItemDescription> : null}
                </ItemContent>
                <ItemActions>
                  {account.id === "claude-api" && state !== "ready" ? <Button variant="outline" size="sm" disabled>{t("Add key")}</Button> : null}
                  <Badge variant={account.statusId && on ? "secondary" : "outline"} tone={account.statusId && on ? "success" : "default"}>{statusLabel(account, state)}</Badge>
                </ItemActions>
              </Item>
            </Fragment>
          );
        })}
      </ItemGroup>
    </section>
  );
}
