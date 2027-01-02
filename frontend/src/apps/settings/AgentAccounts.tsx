import { i18n } from "@lingui/core";
import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { getIcon } from "@maipai/ui/src/icons";
import { ApiError, type Roster } from "@/lib/api";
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

/** Claude Code's sign-in, as the three things that happen: sign in on Claude's page, approve there, paste the long code back. The code leaves
 *  the box as it is sent and is kept nowhere. A value of digits only is Claude's emailed number, which belongs on Claude's page, so it is not sent. */
function ClaudeSignIn({ url, hint, send }: { url: string | null; hint: string | null; send: (code: string) => void }) {
  const [code, setCode] = useState("");
  const emailed = /^[\d\s-]+$/.test(code.trim());
  return (
    <form className="flex flex-col items-start gap-3" onSubmit={(e) => { e.preventDefault(); const value = code.trim(); if (value && !emailed) { setCode(""); send(value); } }}>
      <ItemTitle>{t("1. Sign in to Claude")}</ItemTitle>
      <ItemDescription clamp={false}>{t("Open the sign-in page and sign in. If Claude emails you a 6-digit number, type it on Claude's page, not here.")}</ItemDescription>
      {url ? <Button asChild size="sm"><a href={url} target="_blank" rel="noreferrer">{t("Open sign-in page")}</a></Button> : null}
      <ItemTitle>{t("2. Press Authorize")}</ItemTitle>
      <ItemDescription clamp={false}>{t("Claude's page asks you to approve the connection.")}</ItemDescription>
      <ItemTitle><label htmlFor="claude-sign-in-code">{t("3. Paste the long code")}</label></ItemTitle>
      <ItemDescription clamp={false}>{t("Claude then shows a long code with a # in it. Copy it, paste it here, and press Finish sign-in.")}</ItemDescription>
      <Input id="claude-sign-in-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
      {emailed ? <ItemDescription clamp={false} role="status">{t("That number goes on Claude's own sign-in page. After you approve, copy the long code Claude shows and paste that here.")}</ItemDescription>
        : hint ? <ItemDescription clamp={false} role="status">{hint}</ItemDescription> : null}
      <Button type="submit" size="sm" disabled={!code.trim() || emailed}>{t("Finish sign-in")}</Button>
    </form>
  );
}

/** The Claude API key: typed by the person, sent once to the hub, never shown again. The box is emptied as it is sent. */
function ApiKeyForm({ personId }: { personId: string }) {
  const [key, setKey] = useState("");
  const client = useQueryClient();
  const save = useMutation({ mutationFn: (value: string) => codingAccountsApi.saveKey("anthropic", value), gcTime: 0, onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ["coding-accounts", personId] }), client.resetQueries({ queryKey: ["code-worker-options"] })]) });
  return (
    <form className="flex flex-col items-start gap-3" onSubmit={(e) => { e.preventDefault(); const value = key.trim(); if (value) { setKey(""); save.mutate(value); } }}>
      <ItemTitle><label htmlFor="claude-api-key">{t("Anthropic API key")}</label></ItemTitle>
      <ItemDescription clamp={false}>{t("Make one in the Anthropic console. Anthropic bills you for each use.")}</ItemDescription>
      <Input id="claude-api-key" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
      {save.isError ? <ItemDescription clamp={false} role="status">{save.error instanceof ApiError ? save.error.message : t("That did not work. Check that Home is running, then try again.")}</ItemDescription> : null}
      <Button type="submit" size="sm" disabled={!key.trim() || save.isPending}>{t("Save key")}</Button>
    </form>
  );
}

/** Settings > Accounts: the coding agents a person can hand work to, with the state the hub reports. No login is read or stored here; the one thing
 *  typed is Claude Code's sign-in code, sent straight on to the program that asked for it, and the Claude API key, sent once to the hub. */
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
  const client = useQueryClient();
  const removeKey = useMutation({ mutationFn: () => codingAccountsApi.removeKey("anthropic"), onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ["coding-accounts", person.id] }), client.resetQueries({ queryKey: ["code-worker-options"] })]) });
  const keyHint = status.data?.agents.find((a) => a.id === "claude_api")?.hint;
  const accounts = AGENT_ACCOUNTS;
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
          const apiKey = account.id === "claude-api";
          const switchedOff = on && status.data?.agents.find((a) => a.id === account.statusId)?.turned_off === true;
          return (
            <Fragment key={account.id}>
              {index > 0 ? <ItemSeparator variant="inset" /> : null}
              <Item size="setting" data-agent={account.id}>
                <ItemMedia variant="icon"><Icon aria-hidden="true" /></ItemMedia>
                <ItemContent>
                  <ItemTitle>{agentName(account)}</ItemTitle>
                  <ItemDescription clamp={false}>{destination(account.where)}</ItemDescription>
                  {account.id === "claude-code" && on && claude.view?.state === "signed_in" ? <ItemDescription clamp={false} role="status">{t("Sign-in finished. Claude Code is connected.")}</ItemDescription> : null}
                  {apiKey && on && keyHint ? <ItemDescription clamp={false}>{t("Saved key: {hint}", { hint: keyHint })}</ItemDescription> : null}
                </ItemContent>
                <ItemActions>
                  {(account.id !== "codex" && !claudeOff) || on ? <Badge variant={account.statusId && on && !switchedOff ? "secondary" : "outline"} tone={account.statusId && on && !switchedOff ? "success" : "default"}>{switchedOff ? t("Turned off") : statusLabel(account, state)}</Badge> : null}
                  {apiKey && on ? <Button variant="outline" size="sm" disabled={removeKey.isPending} onClick={() => removeKey.mutate()}>{t("Remove key")}</Button> : null}
                  {account.id === "codex" && on ? <Button variant="outline" size="sm" disabled={signIn.disconnect.isPending} onClick={() => signIn.disconnect.mutate()}>{t("Disconnect")}</Button> : null}
                  {account.id === "claude-code" && on ? <Button variant="outline" size="sm" disabled={claude.disconnect.isPending} onClick={() => claude.disconnect.mutate()}>{t("Disconnect")}</Button> : null}
                  {codexOff && !signIn.waiting && state !== "checking" ? <Button variant="outline" size="sm" disabled={signIn.connect.isPending} onClick={() => signIn.connect.mutate()}>{signIn.connect.isPending ? t("Connecting.") : t("Connect")}</Button> : null}
                  {codexOff && signIn.view?.state === "waiting" ? <Button variant="outline" size="sm" disabled={signIn.cancel.isPending} onClick={() => signIn.cancel.mutate()}>{t("Cancel")}</Button> : null}
                  {claudeOff && !claudeOpen && state !== "checking" ? <Button variant="outline" size="sm" disabled={claude.connect.isPending} onClick={() => claude.connect.mutate()}>{claude.connect.isPending ? t("Connecting.") : t("Connect")}</Button> : null}
                  {claudeOff && claudeOpen ? <Button variant="outline" size="sm" disabled={claude.cancel.isPending} onClick={() => claude.cancel.mutate()}>{t("Cancel")}</Button> : null}
                </ItemActions>
                {switchedOff ? <ItemFooter><ItemDescription clamp={false} role="status">{t("Turn it on under AI and media, Coding, Outside agents.")}</ItemDescription></ItemFooter> : null}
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
                {apiKey && !on && state !== "checking" ? (
                  <ItemFooter>
                    <Item variant="muted" size="sm" data-slot="agent-sign-in"><ItemContent><ApiKeyForm personId={person.id} /></ItemContent></Item>
                  </ItemFooter>
                ) : null}
                {(claudeOff && claudeOpen) || (account.id === "claude-code" && claude.message) ? (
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
