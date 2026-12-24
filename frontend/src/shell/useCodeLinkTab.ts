// CODE-08 step 7 (C24): the old Code link's Notes or Terminal tab arrives as ?tab=code-<name>. The workspace tabs register after the chat
// loads, so the pane selects the tab when it appears. One shot per (conversation, tab): a later manual tab choice or an unrelated
// param change never pulls the pane back, and a second chat with the same query fires for itself. `scope` names the conversation when
// it is not in the query (a path-based chat); otherwise the `conversation` param does.
import { useEffect, useRef } from "react";

export function useCodeLinkTab({ search, scope, tabs, select, open }: { search: string; scope?: string; tabs: Array<{ id: string }>; select: (id: string) => void; open: () => void }): void {
  const params = new URLSearchParams(search);
  const wanted = params.get("tab") ?? "";
  const key = `${scope ?? params.get("conversation") ?? ""}|${wanted}`;
  const available = /^code-[a-z]+$/.test(wanted) && tabs.some((tab) => tab.id === wanted);
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (!available || applied.current === key) return;
    applied.current = key;
    select(wanted);
    open();
  });
}
