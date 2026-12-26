import { i18n } from "@lingui/core";
import { Fragment } from "react";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { getIcon } from "@maipai/ui/src/icons";
import type { Roster } from "@/lib/api";
import { AGENT_ACCOUNTS, type AgentAccount } from "@/apps/settings/agentAccountsFixture";

const t = (message: string, values?: Record<string, string>) => i18n._({ id: message, message, values });

/** Plain labels for the agent names and where each one runs. Names are product names, shown as words only (TRADEMARKS.md). */
export const agentName = (account: Pick<AgentAccount, "id" | "name">): string => t(account.name);
export const whereLabel = (where: AgentAccount["where"]): string =>
  where === "home" ? t("Runs in your home") : where === "anthropic" ? t("Runs on Anthropic") : t("Runs on OpenAI");

function statusLabel(status: AgentAccount["status"]): string {
  return status === "connected" ? t("Connected") : status === "ready" ? t("Ready") : t("Set up");
}

function line(account: AgentAccount): string {
  const computer = account.computer ?? t("that computer");
  if (account.id === "local") return t("Runs on a model in your home. No account needed.");
  if (account.id === "claude-code") return account.status === "connected"
    ? t("Uses the sign-in on that computer ({computer}). Home never holds the token.", { computer })
    : t("Uses the sign-in on that computer. Sign in to Claude Code there and it shows up here. Home never holds the token.");
  if (account.id === "codex") return account.status === "connected"
    ? t("Uses your ChatGPT sign-in on that computer ({computer}). Home never holds the token.", { computer })
    : t("Uses your ChatGPT sign-in on that computer. Sign in to Codex there and it shows up here. Home never holds the token.");
  return t("Pay per token with your own key, run through the same coding tools.");
}

/** Settings > Accounts: the coding agents a person can hand work to. Phase 1 draws fixture rows; no credential is read, stored or typed here. */
export function AgentAccountsSettings({ person }: { person: Pick<Roster, "id" | "display_name"> }) {
  return (
    <section aria-label={t("Coding agents for {name}", { name: person.display_name })} className="flex flex-col gap-3">
      <p className="text-supporting text-muted-foreground">{t("Agents you can hand coding work to. Local coder stays in your home. The others send that work to Anthropic or OpenAI.")}</p>
      <ItemGroup variant="card">
        {AGENT_ACCOUNTS.map((account, index) => {
          const Icon = getIcon(account.glyph);
          return (
            <Fragment key={account.id}>
              {index > 0 ? <ItemSeparator variant="inset" /> : null}
              <Item size="setting" data-agent={account.id}>
                <ItemMedia variant="icon"><Icon aria-hidden="true" /></ItemMedia>
                <ItemContent>
                  <ItemTitle>{agentName(account)}</ItemTitle>
                  <ItemDescription clamp={false}>{line(account)}</ItemDescription>
                  <ItemDescription clamp={false}>{whereLabel(account.where)}</ItemDescription>
                  {account.id === "claude-api" ? <ItemDescription clamp={false}>{t("Adding a key is not available yet.")}</ItemDescription> : null}
                </ItemContent>
                <ItemActions>
                  {account.id === "claude-api" ? <Button variant="outline" size="sm" disabled>{t("Add key")}</Button> : null}
                  <Badge variant={account.status === "connected" ? "secondary" : "outline"} tone={account.status === "connected" ? "success" : "default"}>{statusLabel(account.status)}</Badge>
                </ItemActions>
              </Item>
            </Fragment>
          );
        })}
      </ItemGroup>
    </section>
  );
}
