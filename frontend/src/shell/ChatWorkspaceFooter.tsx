import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { StatusFooter } from "@maipai/ui/src/elements/status-footer";
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import { codeApi } from "@/apps/code/codeApi";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { useChatWorkspace } from "./chatWorkspacePane";
import { useCodingOn } from "./composer/useCodingOn";
import { ModeControl } from "./composer/ModeControl";
import { PhoneMetaRow } from "./composer/PhoneMetaRow";
import { setPick, requestMenu, useComposerPick } from "./composer/composerPick";
import { useWorkerLocked } from "./composer/ComposerSlot";
import { workspaceFooterFacts, type WorkspaceFooterFacts } from "./chatWorkspaceFacts";

/** The kit status footer with a small handle that folds it into a drawer. The fold is the person's own choice for this view. */
export function ChatWorkspaceFooterView({ facts }: { facts: WorkspaceFooterFacts }) {
  const [open, setOpen] = useState(true);
  const label = open ? i18n._({ id: "Hide status", message: "Hide status" }) : i18n._({ id: "Show status", message: "Show status" });
  const Chevron = getIcon(open ? "chevron-down" : "chevron-up");
  return <>
    {open ? <StatusFooter {...facts} /> : null}
    <span className={open ? "absolute top-0 right-0" : "self-end"}><Button variant="ghost" size="icon-xs" aria-label={label} aria-expanded={open} title={label} onClick={() => setOpen((was) => !was)}><Chevron aria-hidden="true" /></Button></span>
  </>;
}

/** Under the composer, only in a conversation that holds a coding session (the same published session the pane tabs use). Same query keys as the pane: no extra polling. */
export function ChatWorkspaceFooter() {
  const { sessionId } = useChatWorkspace();
  const view = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId!), enabled: Boolean(sessionId), retry: false, refetchInterval: false });
  const context = useQuery({ queryKey: ["code-context", sessionId], queryFn: () => codeApi.context(sessionId!), enabled: Boolean(sessionId), retry: false, refetchInterval: false });
  const phone = useIsPhoneLayout();
  const codingOn = useCodingOn();
  const { permission } = useComposerPick();
  const workerLocked = useWorkerLocked(codingOn);
  if (!sessionId || !view.data) return null;
  const facts = workspaceFooterFacts(view.data, context.data);
  // On a phone the footer and the composer's meta become one quiet row; a person with coding off gets none of it.
  if (phone) return codingOn ? <div data-slot="chat-workspace-footer" className="flex flex-col"><PhoneMetaRow facts={facts} mode={permission} onMode={(next) => setPick({ permission: next })} workerLocked={workerLocked} onWorker={() => requestMenu("pick")} /></div> : null;
  return <div data-slot="chat-workspace-footer" className="relative flex flex-col">{codingOn ? <div data-slot="chat-workspace-mode" className="flex px-3 pt-1"><ModeControl mode={permission} onMode={(next) => setPick({ permission: next })} /></div> : null}<ChatWorkspaceFooterView facts={facts} /></div>;
}
