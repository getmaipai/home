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
export function WithoutAsking({ person }: { person: { id: string } }) {
  const client = useQueryClient();
  const scopeValue = `person:${person.id}`;
  const rules = useQuery({ queryKey: ["settings-values", scopeValue], queryFn: () => api.settingsValues(scopeValue, "approvals.plain_rules") });
  const [error, setError] = useState("");
  let rows: Array<{ action: string; decision: string; words: string }> = [];
  try { const value = rules.data?.[0]?.value; rows = typeof value === "string" ? JSON.parse(value) : []; } catch { rows = []; }
  const remove = async (action: string) => {
    try { await api.setSetting(scopeValue, "approvals.plain_rules", JSON.stringify(rows.filter((row) => row.action !== action))); await client.invalidateQueries({ queryKey: ["settings-values", scopeValue] }); }
    catch { setError(i18n._({ id: "Could not remove that rule.", message: "Could not remove that rule." })); }
  };
  return (
    <Section heading={i18n._({ id: "What it may do without asking", message: "What it may do without asking" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Choose for each kind of change: do it at once, ask first, or never. Safety checks may still ask first.", message: "Choose for each kind of change: do it at once, ask first, or never. Safety checks may still ask first." })}</p>
      <SettingsRenderer scope="household" scopeValue="household" includeKeys={WITHOUT_ASKING_KEYS} plainRows />
      <h3>{i18n._({ id: "Your written rules", message: "Your written rules" })}</h3>
      {error ? <p role="alert">{error}</p> : null}
      <ItemGroup variant="card">{rows.map((row) => <Item key={row.action} size="setting"><ItemContent><ItemTitle>{row.words}</ItemTitle><ItemDescription>{row.action}: {row.decision}</ItemDescription></ItemContent><ItemActions><Button variant="outline" onClick={() => void remove(row.action)}>{i18n._({ id: "Remove", message: "Remove" })}</Button></ItemActions></Item>)}</ItemGroup>
    </Section>
  );
}
