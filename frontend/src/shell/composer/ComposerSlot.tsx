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
import { ModeControl } from "@/shell/composer/ModeControl";

/** One main worker per session (decision 26): the worker is a choice until the session's first coding turn, fixed after it. Model and effort stay changeable.
 * Same query key as the thread's own transcript read, so the answer is shared, not fetched twice; no interval here. */
export function useWorkerLocked(codingOn: boolean): boolean {
  const { choice } = useComposerPick();
  const { sessionId } = useChatWorkspace();
  const turns = useQuery({ queryKey: ["code-messages", sessionId, "tail"], queryFn: async () => (await codeApi.messagePage(sessionId!, undefined, 50)).messages, enabled: codingOn && Boolean(sessionId), retry: false });
  return codingOn && choice.kind === "code" && (turns.data?.length ?? 0) > 0;
}

function useLoadedPick() {
  const codingOn = useCodingOn();
  const person = useContext(WakeWordPersonContext);
  const pickedMode = useSyncExternalStore(subscribeComposerMode, pickedComposerMode);
  const { sessionId } = useChatWorkspace();
  const locked = useWorkerLocked(codingOn);
  useEffect(() => { if (person?.id) loadPick(person.id, codingOn); }, [person?.id, codingOn]);
  return { codingOn, pickedMode, sessionId, locked };
}

/** The permission the next session starts with. */
function PickPermission() {
  const { permission } = useComposerPick();
  return <ModeControl mode={permission} onMode={(mode) => setPick({ permission: mode })} />;
}

/** PREP-21, wide screens: who answers (worker, model and effort, or the Answer style with coding off), as the one control in the row under the
 * box. The box keeps only Add, the text, mic, voice and Send. In Picture, Video or Song the mode's own chips show instead (the kit draws them). */
export function ComposerRowPicker() {
  const { codingOn, pickedMode, sessionId, locked } = useLoadedPick();
  const picker = useComposerPickerProps(codingOn, locked, true);
  if (!codingOn) return <ComposerTrailingWithThinkingMode extras={false} />;
  if (pickedMode !== ASK_MODE) return null;
  // Permissions is its own control under the box, for Local too; once a session is open the footer holds it.
  return <><ComposerAgentPicker {...picker} />{sessionId ? null : <PickPermission />}</>;
}

/** A phone's trailing slot in the input row. Coding on: the one Auto picker plus the collapsed permission control. Coding off: the Answer style
 * control, so a chat-only person sees no coding control. */
export function ComposerSlot() {
  const { codingOn, pickedMode, sessionId, locked } = useLoadedPick();
  const phone = useIsPhoneLayout();
  const picker = useComposerPickerProps(codingOn, locked);
  if (!codingOn) return <ComposerTrailingWithThinkingMode />;
  if (pickedMode !== ASK_MODE) return <ComposerExtraControls />;
  if (phone) return <>{sessionId ? null : <PickPermission />}<PhoneComposerTrailing picker={picker} sessionOpen={Boolean(sessionId)} /></>;
  return (
    <>
      <ComposerAgentPicker {...picker} />
      {sessionId ? null : <PickPermission />}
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
