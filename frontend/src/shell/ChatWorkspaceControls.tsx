import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { threadContext } from "@/apps/code/threadContext";
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { modeName } from "@/apps/code/codeWords";
import { modeHelp } from "@/apps/code/codeTranscript";
import { TierChip, TierSegment, type TierId } from "@maipai/ui/src/elements/tier-segment";
import { Input } from "@maipai/ui/src/ui/input";
import { codeApi, type CodeSession } from "@/apps/code/codeApi";
import { ContextRing } from "@/apps/code/ContextRing";
import { TIER_ICONS, tierOptions } from "@/apps/code/NewSession";
import { noteModeChange } from "./modeChangeHint";
import { useSelfEditConfirm } from "@/apps/code/useSelfEditConfirm";
import { useCodeSessionLive } from "@/apps/code/useCodeSessionLive";
import { useCodeReadiness } from "@/apps/code/useCodeReadiness";
import { isBusy, stateWord, tierWord } from "@/apps/code/codeTranscript";
import { CODE_TIERS_KEY } from "@/apps/code/NewSession";
import { useChatWorkspace } from "./chatWorkspacePane";

const ChevronDownIcon = getIcon("chevron-down");

/** "title" is the editable title and state (the pane header title slot), "actions" the stop, level, mode and context ring (its action slot), "all" both in one run (the phone drawer). */
export function ChatWorkspaceControls({ part = "all", fallback = null }: { part?: "all" | "title" | "actions" | "pane-title" | "pane-actions"; fallback?: React.ReactNode } = {}) {
  const { sessionId } = useChatWorkspace();
  const client = useQueryClient();
  const view = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId!), enabled: !!sessionId, retry: false, refetchInterval: false });
  const session = view.data?.session;
  const readiness = useCodeReadiness(!!sessionId);
  useCodeSessionLive(sessionId, readiness.ready === true);
  const tiers = useQuery({ queryKey: CODE_TIERS_KEY, queryFn: codeApi.tiers, enabled: !!sessionId, retry: false });
  const context = useQuery({ queryKey: ["code-context", session?.id], queryFn: () => codeApi.context(session!.id), enabled: !!session, retry: false });
  const storage = useQuery({ queryKey: ["code-storage"], queryFn: codeApi.storage, enabled: !!session, retry: false });
  // The hub lists Full access only for a person it may be offered to.
  const modes = useQuery({ queryKey: ["code-modes"], queryFn: codeApi.modes, enabled: !!session, retry: false, refetchInterval: false });
  const offered = ["ask", "auto_edit", "plan", "measure_first", ...(modes.data?.modes?.some((mode) => mode.id === "full_access") ? ["full_access" as const] : [])] as CodeSession["mode"][];
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState("");
  const [maxNext, setMaxNext] = useState(false);
  const refresh = async () => { await Promise.all([client.invalidateQueries({ queryKey: ["code-session", session?.id] }), client.invalidateQueries({ queryKey: ["code-sessions"] })]); };
  const changeMode = async (mode: CodeSession["mode"]) => { if (!session) return; await codeApi.setMode(session.id, mode, mode === "auto_edit" || mode === "full_access"); noteModeChange(session.id, session.state === "working"); await refresh(); };
  const confirm = useSelfEditConfirm((mode) => { void changeMode(mode); });
  // The docked pane's header always names the session and its state (and Stop while it works), even before coding is ready or while paused; the full controls need a ready session.
  const paneHeader = part === "pane-title" || part === "pane-actions" || part === "title" || part === "actions";
  if (!sessionId || !session || (!paneHeader && (readiness.ready !== true || session.state === "paused"))) return part === "title" || part === "pane-title" ? <>{fallback}</> : null;
  if (!renaming && title !== session.title) setTitle(session.title);
  const changeTier = async (tier: TierId) => { await codeApi.setTier(session.id, tier); setMaxNext(tier === "max" && isBusy(session.state)); await client.invalidateQueries({ queryKey: CODE_TIERS_KEY }); await refresh(); };
  const rename = async () => { const next = title.trim(); if (!next || next === session.title) { setRenaming(false); return; } await codeApi.rename(session.id, next); setRenaming(false); await refresh(); };
  // The pane header is one short, narrow row: the title takes the title slot, the mode menu the action slot, and the level and context ring sit at the foot of that menu. The phone drawer and a bare mount have room for one run.
  const inPane = part === "title";
  const compact = part === "actions";
  const tierControl = (tiers.data?.tiers.length ?? 0) > 1 ? <TierSegment value={session.tier ?? "standard"} onValueChange={(next) => void changeTier(next)} tiers={tierOptions(tiers.data!.tiers)} presentation="segment" density="compact" label={i18n._({ id: "Level", message: "Level" })} /> : <TierChip tier={session.tier ?? "standard"} />;
  const titleField = renaming ? <Input ref={(el) => { el?.focus(); }} aria-label={i18n._({ id: "Session title", message: "Session title" })} value={title} maxLength={120} onChange={(event) => setTitle(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") void rename(); if (event.key === "Escape") { event.stopPropagation(); setRenaming(false); } }} onBlur={() => void rename()} /> : <Button variant="ghost" size={inPane ? "xs" : "sm"} onClick={() => { setTitle(session.title); setRenaming(true); }} aria-label={i18n._({ id: "Rename session", message: "Rename session" })} title={session.title}><span className={inPane ? "block max-w-[70cqw] truncate" : "block max-w-[100cqw] truncate"}>{session.title}</span></Button>;
  const modeMenu = <DropdownMenu>
    <DropdownMenuTrigger asChild><Button variant="ghost" size={compact ? "xs" : "sm"} aria-label={i18n._({ id: "Mode", message: "Mode" })}>{modeName(session.mode)}<ChevronDownIcon aria-hidden /></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end" width="content">
      <DropdownMenuRadioGroup value={session.mode} onValueChange={(mode) => { if (mode) confirm.pick(mode as CodeSession["mode"]); }}>
        {offered.map((m) => <DropdownMenuRadioItem key={m} value={m}>
          <span className="flex flex-col"><span>{modeName(m)}</span><span className="text-muted-foreground text-supporting">{modeHelp(m)}</span></span>
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
      {compact ? <><DropdownMenuSeparator /><DropdownMenuGroup><DropdownMenuLabel>{i18n._({ id: "Level", message: "Level" })}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={session.tier ?? "standard"} onValueChange={(next) => { if (next && (tiers.data?.tiers.length ?? 0) > 1) void changeTier(next as TierId); }}>
          {(tiers.data?.tiers.length ?? 0) > 1 ? tiers.data!.tiers.map((id) => { const Icon = getIcon(TIER_ICONS[id]); return <DropdownMenuRadioItem key={id} value={id}><Icon aria-hidden />{tierWord(id)}</DropdownMenuRadioItem>; }) : <DropdownMenuRadioItem value={session.tier ?? "standard"}>{tierWord(session.tier ?? "standard")}</DropdownMenuRadioItem>}
        </DropdownMenuRadioGroup></DropdownMenuGroup><DropdownMenuSeparator /><DropdownMenuGroup><DropdownMenuLabel><ContextRing context={threadContext(view.data, context.data)} storage={storage.data} labelled /></DropdownMenuLabel></DropdownMenuGroup></> : null}
    </DropdownMenuContent>
  </DropdownMenu>;
  const stop = isBusy(session.state) ? <Button variant="outline" size="sm" onClick={() => void codeApi.stop(session.id).then(refresh)}>{i18n._({ id: "Stop", message: "Stop" })}</Button> : null;
  const maxChip = maxNext ? <TierChip tier="max" label={i18n._({ id: "Max from the next message", message: "Max from the next message" })} /> : null;
  const state = <span className={inPane && !isBusy(session.state) ? "sr-only" : undefined}>{stateWord(session.state)}</span>;
  const tail = <>{confirm.dialog}<span className="sr-only">{tierWord(session.tier ?? "standard")}</span></>;
  // The docked pane's header: the title on its own row, then one quiet line (state, then the mode menu); Stop sits at the end only while the agent works.
  if (part === "pane-title") return <span className="flex min-w-0 flex-col items-start leading-tight"><span className="flex w-full min-w-0 items-center overflow-hidden @container">{titleField}</span><span className="px-2 text-supporting text-muted-foreground">{stateWord(session.state)}</span>{confirm.dialog}</span>;
  if (part === "pane-actions") return <>{stop}{maxChip}</>;
  if (inPane) return <span className="flex w-full min-w-24 items-center overflow-hidden @container">{titleField}{state}</span>;
  if (part === "actions") return <>{stop}{maxChip}{readiness.ready === true && session.state !== "paused" ? modeMenu : null}{confirm.dialog}</>;
  return <>
    <span className="flex w-full min-w-0 items-center overflow-hidden @container">{titleField}</span>
    {state}
    {stop}
    {compact ? null : tierControl}
    {maxChip}
    {modeMenu}
    <ContextRing context={threadContext(view.data, context.data)} storage={storage.data} labelled />
    {tail}
  </>;
}
