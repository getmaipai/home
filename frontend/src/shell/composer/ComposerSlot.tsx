import { useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { useAui } from "@assistant-ui/react";
import { ASK_MODE, pickedComposerMode, subscribeComposerMode } from "@/apps/chat/chatComposerHint";
import { ComposerExtraControls, ComposerTrailingWithThinkingMode } from "@/apps/chat/chatThreadSlots";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { ComposerAgentPicker, useComposerPickerProps } from "@/shell/composer/ComposerPicker";
import { PhoneComposerTrailing } from "@/shell/composer/PhoneComposerBox";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";
import { useQuery } from "@tanstack/react-query";
import { codeApi } from "@/apps/code/codeApi";
import { composerSlashCommands, loadPick, requestMenu, setPick, useComposerPick, type ComposerSlash } from "@/shell/composer/composerPick";
import { useCodingOn } from "@/shell/composer/useCodingOn";
import { usePickerHost } from "@/shell/composer/pickerHost";
import { createPortal } from "react-dom";

/** One main worker per session (decision 26): the worker is a choice until the session's first coding turn, fixed after it. Model and effort stay changeable.
 * Same query key as the thread's own transcript read, so the answer is shared, not fetched twice; no interval here. */
export function useWorkerLocked(codingOn: boolean): boolean {
  const { choice } = useComposerPick();
  const { sessionId } = useChatWorkspace();
  const turns = useQuery({ queryKey: ["code-messages", sessionId, "tail"], queryFn: async () => (await codeApi.messagePage(sessionId!, undefined, 50)).messages, enabled: codingOn && Boolean(sessionId), retry: false });
  return codingOn && choice.kind === "code" && (turns.data?.length ?? 0) > 0;
}

/** The composer's trailing slot. Coding on: the one Auto picker plus the collapsed permission control. Coding off: only today's Answer style
 * control, unchanged, so a chat-only person sees no coding control. In Picture, Video or Song the mode's own chips show instead (the kit draws them). */
export function ComposerSlot() {
  const codingOn = useCodingOn();
  const phone = useIsPhoneLayout();
  const person = useContext(WakeWordPersonContext);
  const pickedMode = useSyncExternalStore(subscribeComposerMode, pickedComposerMode);
  const { sessionId } = useChatWorkspace();
  const locked = useWorkerLocked(codingOn);
  // Wide with the workspace footer on screen: the picker is drawn in the row under the input (I5). Otherwise it stays in the input row.
  const host = usePickerHost();
  const below = Boolean(host) && !phone;
  const picker = useComposerPickerProps(codingOn, locked, below);
  useEffect(() => { if (person?.id) loadPick(person.id, codingOn); }, [person?.id, codingOn]);
  if (!codingOn) return <ComposerTrailingWithThinkingMode />;
  if (pickedMode !== ASK_MODE) return <ComposerExtraControls />;
  if (phone) return <PhoneComposerTrailing picker={picker} sessionOpen={Boolean(sessionId)} />;
  return (
    <>
      {below && host ? createPortal(<ComposerAgentPicker {...picker} />, host) : <ComposerAgentPicker {...picker} />}
      <ComposerExtraControls />
    </>
  );
}

/** `/mode /model /stop /new /plan` for a person with coding on; undefined for anyone else. Local state only in Phase 1. */
export function useComposerSlashCommands(): ComposerSlash[] | undefined {
  const codingOn = useCodingOn();
  const aui = useAui();
  return useMemo(() => codingOn ? composerSlashCommands({
    openPicker: () => requestMenu("pick"),
    openPermission: () => requestMenu("pick"),
    stop: () => { try { aui.thread.cancelRun(); } catch { /* nothing is running */ } },
    newChat: () => { void aui.threads.switchToNewThread(); },
    plan: () => setPick({ permission: "plan" }),
  }) : undefined, [aui, codingOn]);
}
