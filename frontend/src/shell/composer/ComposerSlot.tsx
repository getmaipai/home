import { useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { useAui } from "@assistant-ui/react";
import { ASK_MODE, pickedComposerMode, subscribeComposerMode } from "@/apps/chat/chatComposerHint";
import { ComposerExtraControls, ComposerTrailingWithThinkingMode } from "@/apps/chat/chatThreadSlots";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { ComposerAgentPicker, useComposerPickerProps, usePermissionPickerProps } from "@/shell/composer/ComposerPicker";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";
import { composerSlashCommands, loadPick, requestMenu, setPick, useComposerPick, type ComposerSlash } from "@/shell/composer/composerPick";
import { useCodingOn } from "@/shell/composer/useCodingOn";

/** The composer's trailing slot. Coding on: the one Auto picker plus the collapsed permission control. Coding off: only today's Answer style
 * control, unchanged, so a chat-only person sees no coding control. In Picture, Video or Song the mode's own chips show instead (the kit draws them). */
export function ComposerSlot() {
  const codingOn = useCodingOn();
  const person = useContext(WakeWordPersonContext);
  const pickedMode = useSyncExternalStore(subscribeComposerMode, pickedComposerMode);
  const { choice } = useComposerPick();
  // A started outside-agent session keeps its worker (decision 26); the picker shows the lock and still lets model and effort change.
  const locked = Boolean(useChatWorkspace().sessionId) && choice.kind === "code" && choice.agent !== "local";
  const picker = useComposerPickerProps(codingOn, locked);
  const permission = usePermissionPickerProps();
  useEffect(() => { if (person?.id) loadPick(person.id, codingOn); }, [person?.id, codingOn]);
  if (!codingOn) return <ComposerTrailingWithThinkingMode />;
  if (pickedMode !== ASK_MODE) return <ComposerExtraControls />;
  return (
    <>
      <ComposerAgentPicker {...picker} />
      <ComposerAgentPicker {...permission} />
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
    openPermission: () => requestMenu("permission"),
    stop: () => { try { aui.thread.cancelRun(); } catch { /* nothing is running */ } },
    newChat: () => { void aui.threads.switchToNewThread(); },
    plan: () => setPick({ permission: "plan" }),
  }) : undefined, [aui, codingOn]);
}
