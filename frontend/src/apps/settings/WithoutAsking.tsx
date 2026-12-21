import { i18n } from "@lingui/core";
import { Section } from "@maipai/ui/src/primitives/Section";
import { SettingsRenderer } from "@/shell/pages/settings/SettingsRenderer";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { useState } from "react";

export const WITHOUT_ASKING_KEYS = ["tools.remind.mode", "tools.timer.mode", "tools.house.mode", "tools.lists.mode"];

/** ASSIST-SETTINGS-01: one place for what the assistant may do without asking. The rules are the ordinary household settings, drawn by
 * the one settings renderer; anything that sends or spends always asks and is not offered here. */
export function WithoutAsking({ person }: { person: { id: string; role?: string } }) {
  const client = useQueryClient();
  const scopeValue = `person:${person.id}`;
  const rules = useQuery({ queryKey: ["settings-values", scopeValue], queryFn: () => api.settingsValues(scopeValue) });
  const [error, setError] = useState("");
  let rows: Array<{ action: string; decision: string; words: string }> = [];
  try { const value = rules.data?.find((row) => row.key === "approvals.plain_rules")?.value; const parsed: unknown = typeof value === "string" ? JSON.parse(value) : []; rows = Array.isArray(parsed) ? parsed : []; } catch { rows = []; }
  const remove = async (action: string) => {
    try { await api.setSetting(scopeValue, "approvals.plain_rules", JSON.stringify(rows.filter((row) => row.action !== action))); await client.invalidateQueries({ queryKey: ["settings-values", scopeValue] }); }
    catch { setError(i18n._({ id: "Could not remove that rule.", message: "Could not remove that rule." })); }
  };
  return (
    <Section heading={i18n._({ id: "What it may do without asking", message: "What it may do without asking" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Choose for each kind of change: do it at once, ask first, or never. Safety checks may still ask first.", message: "Choose for each kind of change: do it at once, ask first, or never. Safety checks may still ask first." })}</p>
      {person.role === "owner" || person.role === "admin" ? <SettingsRenderer scope="household" scopeValue="household" includeKeys={WITHOUT_ASKING_KEYS} plainRows /> : null}
      <h3 className="text-section font-semibold">{i18n._({ id: "Your written rules", message: "Your written rules" })}</h3>
      {error ? <p role="alert">{error}</p> : null}
      {rows.length ? <ItemGroup variant="card">{rows.map((row) => <Item key={row.action} size="setting"><ItemContent><ItemTitle>{row.words}</ItemTitle><ItemDescription>{ruleDescription(row.decision, row.action)}</ItemDescription></ItemContent><ItemActions><Button variant="outline" onClick={() => void remove(row.action)}>{i18n._({ id: "Remove", message: "Remove" })}</Button></ItemActions></Item>)}</ItemGroup> : <p className="text-body text-muted-foreground">{i18n._({ id: "To add a written rule, tell the assistant in chat what it should ask you about or never do.", message: "To add a written rule, tell the assistant in chat what it should ask you about or never do." })}</p>}
    </Section>
  );
}

function ruleDescription(decision: string, action: string): string {
  const decisions: Record<string, string> = {
    ask: i18n._({ id: "Asks first", message: "Asks first" }),
    block: i18n._({ id: "Never", message: "Never" }),
    allow: i18n._({ id: "Does it without asking", message: "Does it without asking" }),
  };
  const actions: Record<string, string> = {
    purchase: i18n._({ id: "buying", message: "buying" }),
    buy: i18n._({ id: "buying", message: "buying" }),
    shop: i18n._({ id: "buying", message: "buying" }),
    send_message: i18n._({ id: "sending messages", message: "sending messages" }),
    send: i18n._({ id: "sending messages", message: "sending messages" }),
    email: i18n._({ id: "sending messages", message: "sending messages" }),
    mail_send: i18n._({ id: "sending messages", message: "sending messages" }),
    delete: i18n._({ id: "deleting things", message: "deleting things" }),
    delete_item: i18n._({ id: "deleting things", message: "deleting things" }),
    delete_list: i18n._({ id: "deleting things", message: "deleting things" }),
    delete_reminder: i18n._({ id: "deleting things", message: "deleting things" }),
    remove: i18n._({ id: "deleting things", message: "deleting things" }),
    remove_event: i18n._({ id: "deleting things", message: "deleting things" }),
    change: i18n._({ id: "changing things", message: "changing things" }),
    edit: i18n._({ id: "changing things", message: "changing things" }),
    update: i18n._({ id: "changing things", message: "changing things" }),
    add: i18n._({ id: "changing things", message: "changing things" }),
    create: i18n._({ id: "changing things", message: "changing things" }),
    write: i18n._({ id: "changing things", message: "changing things" }),
    run: i18n._({ id: "running commands", message: "running commands" }),
    run_command: i18n._({ id: "running commands", message: "running commands" }),
    command: i18n._({ id: "running commands", message: "running commands" }),
    execute: i18n._({ id: "running commands", message: "running commands" }),
    start: i18n._({ id: "running commands", message: "running commands" }),
    pair: i18n._({ id: "connecting devices", message: "connecting devices" }),
    pairing: i18n._({ id: "connecting devices", message: "connecting devices" }),
    pair_device: i18n._({ id: "connecting devices", message: "connecting devices" }),
    companion_publish: i18n._({ id: "sharing companions", message: "sharing companions" }),
    publish_companion: i18n._({ id: "sharing companions", message: "sharing companions" }),
    computer_grant: i18n._({ id: "granting computer access", message: "granting computer access" }),
    computer_grants: i18n._({ id: "granting computer access", message: "granting computer access" }),
  };
  return `${decisions[decision] ?? decisions.ask}: ${actions[action] ?? i18n._({ id: "making changes", message: "making changes" })}`;
}
