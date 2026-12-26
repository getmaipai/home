import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusFooter } from "@maipai/ui/src/elements/status-footer";
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import { codeApi, type CodeSession, type CodeTier } from "@/apps/code/codeApi";
import { CODE_TIERS_KEY } from "@/apps/code/NewSession";
import { useSelfEditConfirm } from "@/apps/code/useSelfEditConfirm";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { ActivityFact } from "@/apps/code/codeThreadParts";
import { useChatWorkspace } from "./chatWorkspacePane";
import { useCodingOn } from "./composer/useCodingOn";
import { PhoneMetaRow } from "./composer/PhoneMetaRow";
import { setPick, requestMenu, useComposerPick, PERMISSION_MODES, type PermissionMode } from "./composer/composerPick";
import { useWorkerLocked } from "./composer/ComposerSlot";
import { modeName } from "@/apps/code/codeWords";
import { noteModeChange, useModeChangeHint } from "./modeChangeHint";
import { workspaceFooterFacts, type WorkspaceFooterFacts } from "./chatWorkspaceFacts";

/** The kit status footer with a small handle that folds it into a drawer. The fold is the person's own choice for this view. */
export function ChatWorkspaceFooterView({ facts, activity }: { facts: WorkspaceFooterFacts; activity?: string | null | undefined }) {
  // The session mode is shown once (the composer's own mode pill); the strip keeps the other facts.
  const { permissionMode, ...rest } = facts;
  void permissionMode;
  const [open, setOpen] = useState(true);
  const label = open ? i18n._({ id: "Hide status", message: "Hide status" }) : i18n._({ id: "Show status", message: "Show status" });
  const Chevron = getIcon(open ? "chevron-down" : "chevron-up");
  return <>
    {open ? <StatusFooter {...rest} /> : null}
    {open && activity ? <span data-slot="status-activity" className="pointer-events-none absolute top-0 right-9 flex min-h-6 items-center"><ActivityFact text={activity} /></span> : null}
    <span className={open ? "absolute top-0 right-0" : "self-end"}><Button variant="ghost" size="icon-xs" aria-label={label} aria-expanded={open} title={label} onClick={() => setOpen((was) => !was)}><Chevron aria-hidden="true" /></Button></span>
  </>;
}

/** Under the composer, only in a conversation that holds a coding session (the same published session the pane tabs use). Same query keys as the pane: no extra polling. */
export function ChatWorkspaceFooter({ activity }: { activity?: string | null | undefined } = {}) {
  const { sessionId } = useChatWorkspace();
  const view = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId!), enabled: Boolean(sessionId), retry: false, refetchInterval: false });
  const context = useQuery({ queryKey: ["code-context", sessionId], queryFn: () => codeApi.context(sessionId!), enabled: Boolean(sessionId), retry: false, refetchInterval: false });
  const phone = useIsPhoneLayout();
  const allowances = useQuery({ queryKey: ["code-allowances", sessionId], queryFn: () => codeApi.allowances(sessionId!), enabled: Boolean(sessionId) && phone, retry: false, refetchInterval: false });
  const tiers = useQuery({ queryKey: CODE_TIERS_KEY, queryFn: codeApi.tiers, enabled: Boolean(sessionId) && phone, retry: false, refetchInterval: false });
  const codingOn = useCodingOn();
  const { permission } = useComposerPick();
  const workerLocked = useWorkerLocked(codingOn);
  const queryClient = useQueryClient();
  // The pick reaches the hub through the existing mode-set route (applies to the next turn). Auto-accept edits takes the hub's second yes first.
  // A refusal leaves the pick as it was. The shown mode is the session's own when the composer lists it.
  const apply = (next: CodeSession["mode"]) => {
    if (!sessionId) return;
    void codeApi.setMode(sessionId, next, next === "auto_edit").then(() => { setPick({ permission: next as PermissionMode }); noteModeChange(sessionId, view.data?.session.state === "working"); return queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] }); }, () => undefined);
  };
  const confirm = useSelfEditConfirm(apply);
  // S2: a phone has no header, so the Level of a local-coder session sits in the meta row; one level on offer needs no control.
  const offered = tiers.data?.tiers ?? [];
  const heldTier: CodeTier = view.data?.session.tier ?? "standard";
  // A session already on a level the hub no longer lists (or lists alone) still names it; the held level joins the list.
  const levels: readonly CodeTier[] = offered.includes(heldTier) ? offered : [...offered, heldTier];
  const level = view.data?.session.agent_kind === "local" && (offered.length > 1 || heldTier !== "standard") ? { value: heldTier, tiers: levels, onChange: (next: CodeTier) => { void codeApi.setTier(sessionId!, next).then(() => queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] }), () => undefined); } } : undefined;
  const hint = useModeChangeHint(sessionId, view.data?.session.state === "working");
  if (!sessionId || !view.data) return null;
  const facts = workspaceFooterFacts(view.data, context.data);
  const sessionMode = view.data.session.mode as PermissionMode;
  // S11: the session's own mode wins. A mode the menu does not list (measures first, works alone) is named as it is, never replaced by the stored pick.
  const listed = PERMISSION_MODES.includes(sessionMode);
  const shown = listed ? sessionMode : permission;
  const modeLabel = listed ? undefined : modeName(sessionMode);
  const hintLine = hint ? <p role="status" data-slot="mode-hint" className="px-3 text-supporting text-muted-foreground">{i18n._({ id: "Applies from the next step", message: "Applies from the next step" })}</p> : null;
  const onMode = (next: PermissionMode) => confirm.pick(next as CodeSession["mode"]);
  // On a phone the footer and the composer's meta become one quiet row; a person with coding off gets none of it.
  if (phone) return codingOn ? <div data-slot="chat-workspace-footer" className="flex flex-col">{confirm.dialog}{hintLine}<PhoneMetaRow facts={facts} mode={shown} modeLabel={modeLabel} onMode={onMode} workerLocked={workerLocked} onWorker={() => requestMenu("pick")} allowedCount={Array.isArray(allowances.data) ? allowances.data.length : undefined} activity={activity} level={level} /></div> : null;
  return <div data-slot="chat-workspace-footer" className="relative flex flex-col">{hintLine}<ChatWorkspaceFooterView facts={facts} activity={activity} /></div>;
}
