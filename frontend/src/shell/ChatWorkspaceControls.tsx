import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@maipai/ui/src/dashboard/components/ui/dropdown-menu";
import { modeName } from "@/apps/code/codeWords";
import { modeHelp } from "@/apps/code/codeTranscript";
import { TierChip, TierSegment, type TierId } from "@maipai/ui/src/elements/tier-segment";
import { Input } from "@maipai/ui/src/ui/input";
import { codeApi, type CodeSession } from "@/apps/code/codeApi";
import { ContextRing } from "@/apps/code/ContextRing";
import { tierOptions } from "@/apps/code/NewSession";
import { useSelfEditConfirm } from "@/apps/code/useSelfEditConfirm";
import { useCodeReadiness } from "@/apps/code/useCodeReadiness";
import { isBusy, stateWord, tierWord } from "@/apps/code/codeTranscript";
import { CODE_TIERS_KEY } from "@/apps/code/NewSession";
import { useChatWorkspace } from "./chatWorkspacePane";
import { api } from "@/lib/api";

const ChevronDownIcon = getIcon("chevron-down");

export function ChatWorkspaceControls() {
  const { sessionId } = useChatWorkspace();
  const client = useQueryClient();
  const view = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId!), enabled: !!sessionId, retry: false, refetchInterval: (q) => q.state.data?.session && isBusy(q.state.data.session.state) ? 1000 : 6000 });
  const session = view.data?.session;
  const readiness = useCodeReadiness();
  const tiers = useQuery({ queryKey: CODE_TIERS_KEY, queryFn: codeApi.tiers, retry: false });
  const context = useQuery({ queryKey: ["code-context", session?.id], queryFn: () => codeApi.context(session!.id), enabled: !!session, retry: false });
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState("");
  const [maxNext, setMaxNext] = useState(false);
  const refresh = async () => { await Promise.all([client.invalidateQueries({ queryKey: ["code-session", session?.id] }), client.invalidateQueries({ queryKey: ["code-sessions"] })]); };
  const changeMode = async (mode: CodeSession["mode"]) => { if (!session) return; await codeApi.setMode(session.id, mode, mode === "auto_edit"); await refresh(); };
  const confirm = useSelfEditConfirm((mode) => { void changeMode(mode); });
  if (!sessionId || !session || readiness.ready !== true || session.state === "paused") return null;
  if (!renaming && title !== session.title) setTitle(session.title);
  const changeTier = async (tier: TierId) => { await codeApi.setTier(session.id, tier); setMaxNext(tier === "max" && isBusy(session.state)); await client.invalidateQueries({ queryKey: CODE_TIERS_KEY }); await refresh(); };
  const rename = async () => { const next = title.trim(); if (!next || next === session.title) { setRenaming(false); return; } await api.renameConversation(sessionId, next); await codeApi.rename(session.id, next); setRenaming(false); await refresh(); };
  return <>
    {renaming ? <Input aria-label={i18n._({ id: "Workspace title", message: "Workspace title" })} value={title} maxLength={120} onChange={(event) => setTitle(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") void rename(); if (event.key === "Escape") setRenaming(false); }} onBlur={() => void rename()} /> : <Button variant="ghost" size="sm" onClick={() => { setTitle(session.title); setRenaming(true); }} aria-label={i18n._({ id: "Rename workspace", message: "Rename workspace" })}>{session.title}</Button>}
    <span>{stateWord(session.state)}</span>
    {isBusy(session.state) ? <Button variant="outline" size="sm" onClick={() => void codeApi.stop(session.id).then(refresh)}>{i18n._({ id: "Stop", message: "Stop" })}</Button> : null}
    {(tiers.data?.tiers.length ?? 0) > 1 ? <TierSegment value={session.tier ?? "standard"} onValueChange={(next) => void changeTier(next)} tiers={tierOptions(tiers.data!.tiers)} presentation="segment" density="compact" label={i18n._({ id: "Level", message: "Level" })} /> : <TierChip tier={session.tier ?? "standard"} />}
    {maxNext ? <TierChip tier="max" label={i18n._({ id: "Max from the next message", message: "Max from the next message" })} /> : null}
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label={i18n._({ id: "Mode", message: "Mode" })} />}>{modeName(session.mode)}<ChevronDownIcon aria-hidden /></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={session.mode} onValueChange={(mode) => { if (mode) confirm.pick(mode as CodeSession["mode"]); }}>
          {(["ask", "auto_edit", "plan"] as const).map((m) => <DropdownMenuRadioItem key={m} value={m}>
            <span className="flex flex-col"><span>{modeName(m)}</span><span className="text-muted-foreground text-supporting">{modeHelp(m)}</span></span>
          </DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    <ContextRing context={context.data} />
    {confirm.dialog}
    <span className="sr-only">{tierWord(session.tier ?? "standard")}</span>
  </>;
}
