import { i18n } from "@lingui/core";
import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { getIcon } from "@maipai/ui/src/icons";
import type { Roster } from "@/lib/api";
import { AGENT_ACCOUNTS, type AgentAccount } from "@/apps/settings/agentList";
import { codingAccountsApi, type AgentState } from "@/apps/settings/codingAccountsApi";
import { useAgentSignIn } from "@/apps/settings/useAgentSignIn";

const t = (message: string, values?: Record<string, string>) => i18n._({ id: message, message, values });

/** Plain labels for the agent names and where each one runs. Names are product names, shown as words only (TRADEMARKS.md). */
export const agentName = (account: Pick<AgentAccount, "id" | "name">): string => t(account.name);
export const whereLabel = (where: AgentAccount["where"]): string =>
  where === "home" ? t("Runs in your home") : where === "anthropic" ? t("Runs on Anthropic") : t("Runs on OpenAI");

type ShownState = AgentState | "checking";

function statusLabel(account: AgentAccount, state: ShownState): string {
  if (!account.statusId) return t("Ready");
  if (state === "ready") return t("Connected");
  if (state === "not_set_up") return t("Not set up");
  if (state === "not_installed") return t("Not installed");
  return state === "checking" ? t("Loading.") : t("Not checked");
}

const destination = (where: AgentAccount["where"]): string =>
  where === "home" ? t("Stays in your home") : where === "anthropic" ? t("Work goes to Anthropic") : t("Work goes to OpenAI");

export const useAccountStatus = (personId: string) => useQuery({ queryKey: ["coding-accounts", personId], queryFn: codingAccountsApi.status, retry: false });

/** Claude Code's sign-in: the link to Claude, then a box for the code Claude shows. The code leaves the box as it is sent and is kept nowhere. */
function ClaudeSignIn({ url, hint, send }: { url: string | null; hint: string | null; send: (code: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <form className="flex flex-col items-start gap-3" onSubmit={(e) => { e.preventDefault(); const value = code.trim(); if (value) { setCode(""); send(value); } }}>
      <ItemTitle>{t("1. Sign in to Claude and copy the code")}</ItemTitle>
      {url ? <Button asChild size="sm"><a href={url} target="_blank" rel="noreferrer">{t("Open sign-in page")}</a></Button> : null}
      <ItemTitle><label htmlFor="claude-sign-in-code">{t("2. Paste the code here")}</label></ItemTitle>
      <Input id="claude-sign-in-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
      {hint ? <ItemDescription clamp={false} role="status">{hint}</ItemDescription> : null}
      <Button type="submit" size="sm" disabled={!code.trim()}>{t("Finish sign-in")}</Button>
    </form>
  );
}

/** Settings > Accounts: the coding agents a person can hand work to, with the state the hub reports. No login is read or stored here; the one thing
 *  typed is Claude Code's sign-in code, sent straight on to the program that asked for it. */
export function AgentAccountsSettings({ person }: { person: Pick<Roster, "id" | "display_name"> }) {
  const status = useAccountStatus(person.id);
  const codexState = status.data?.agents.find((a) => a.id === "codex")?.state;
  const signIn = useAgentSignIn(person.id, !status.data || codexState === "ready");
  const claudeState = status.data?.agents.find((a) => a.id === "claude_code")?.state;
  const claude = useAgentSignIn(person.id, !claudeState || claudeState === "ready", "claude_code");
  const [copied, setCopied] = useState<string | null>(null);
  const [copyRefused, setCopyRefused] = useState(false);
  const copy = async (code: string) => {
    try { await navigator.clipboard.writeText(code); setCopyRefused(false); setCopied(code); } catch { setCopyRefused(true); }
  };
  const waitingFor = signIn.view?.state === "waiting" ? signIn.view : null;
  const claudeChecking = claude.submit.isPending || (claude.view?.state === "starting" && !claude.connect.isPending);
  const claudeOpen = claude.view?.state === "waiting" || claudeChecking;
  const stateOf = (account: AgentAccount): ShownState => status.data?.agents.find((a) => a.id === account.statusId)?.state ?? (status.isPending ? "checking" : "not_checked");
  // Adding a key is not available, so the Claude API row shows only once a key is already set up.
  const accounts = AGENT_ACCOUNTS.filter((account) => account.id !== "claude-api" || stateOf(account) === "ready");
  return (
    <section aria-label={t("Coding agents for {name}", { name: person.display_name })} className="flex flex-col gap-3">
      {status.isError ? <p role="status" className="text-supporting text-muted-foreground">{t("Could not load your accounts. Check that Home is running, then reopen this page.")}</p> : null}
      <ItemGroup variant="card">
        {accounts.map((account, index) => {
          const Icon = getIcon(account.glyph);
          const state = stateOf(account);
          const on = !account.statusId || state === "ready";
          const codexOff = account.id === "codex" && !on;
          const claudeOff = account.id === "claude-code" && !on;
          return (
            <Fragment key={account.id}>
              {index > 0 ? <ItemSeparator variant="inset" /> : null}
              <Item size="setting" data-agent={account.id}>
                <ItemMedia variant="icon"><Icon aria-hidden="true" /></ItemMedia>
                <ItemContent>
                  <ItemTitle>{agentName(account)}</ItemTitle>
                  <ItemDescription clamp={false}>{destination(account.where)}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  {(account.id !== "codex" && !claudeOff) || on ? <Badge variant={account.statusId && on ? "secondary" : "outline"} tone={account.statusId && on ? "success" : "default"}>{statusLabel(account, state)}</Badge> : null}
                  {account.id === "codex" && on ? <Button variant="outline" size="sm" disabled={signIn.disconnect.isPending} onClick={() => signIn.disconnect.mutate()}>{t("Disconnect")}</Button> : null}
                  {codexOff && !signIn.waiting && state !== "checking" ? <Button variant="outline" size="sm" disabled={signIn.connect.isPending} onClick={() => signIn.connect.mutate()}>{signIn.connect.isPending ? t("Connecting.") : t("Connect")}</Button> : null}
                  {codexOff && signIn.view?.state === "waiting" ? <Button variant="outline" size="sm" disabled={signIn.cancel.isPending} onClick={() => signIn.cancel.mutate()}>{t("Cancel")}</Button> : null}
                  {claudeOff && !claudeOpen && state !== "checking" ? <Button variant="outline" size="sm" disabled={claude.connect.isPending} onClick={() => claude.connect.mutate()}>{claude.connect.isPending ? t("Connecting.") : t("Connect")}</Button> : null}
                  {claudeOff && claudeOpen ? <Button variant="outline" size="sm" disabled={claude.cancel.isPending} onClick={() => claude.cancel.mutate()}>{t("Cancel")}</Button> : null}
                </ItemActions>
                {codexOff && (waitingFor || signIn.message) ? (
                  <ItemFooter>
                    <Item variant="muted" size="sm" data-slot="agent-sign-in">
                      <ItemContent>
                        {waitingFor ? (
                          <div className="flex flex-col items-start gap-3">
                            <ItemTitle>{t("1. Copy your code")}</ItemTitle>
                            <div className="flex flex-wrap items-center gap-3">
                              <code className="font-mono text-title break-all select-all">{waitingFor.code}</code>
                              {waitingFor.code ? <Button variant="outline" size="sm" onClick={() => void copy(waitingFor.code!)}>{copied === waitingFor.code ? t("Copied") : t("Copy")}</Button> : null}
                            </div>
                            {copyRefused ? <ItemDescription clamp={false} role="status">{t("Copy is not available in this browser. Select the text and copy it.")}</ItemDescription> : null}
                            <ItemTitle>{t("2. Sign in to ChatGPT and paste it")}</ItemTitle>
                            {waitingFor.url ? <Button asChild size="sm"><a href={waitingFor.url} target="_blank" rel="noreferrer">{t("Open sign-in page")}</a></Button> : null}
                            <ItemDescription clamp={false} role="status">{t("Waiting for you. This updates by itself.")}</ItemDescription>
                          </div>
                        ) : <ItemDescription clamp={false} role="status">{signIn.message}</ItemDescription>}
                      </ItemContent>
                    </Item>
                  </ItemFooter>
                ) : null}
                {claudeOff && (claudeOpen || claude.message) ? (
                  <ItemFooter>
                    <Item variant="muted" size="sm" data-slot="agent-sign-in">
                      <ItemContent>
                        {claudeOpen && !claudeChecking ? <ClaudeSignIn url={claude.view?.url ?? null} hint={claude.view?.message ?? null} send={(code) => claude.submit.mutate(code)} />
                          : <ItemDescription clamp={false} role="status">{claudeChecking ? t("Checking your code.") : claude.message}</ItemDescription>}
                      </ItemContent>
                    </Item>
                  </ItemFooter>
                ) : null}
              </Item>
            </Fragment>
          );
        })}
      </ItemGroup>
    </section>
  );
}
