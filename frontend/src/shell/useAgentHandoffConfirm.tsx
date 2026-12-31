// PREP-42: the yes a person gives before a chat's conversation leaves the home for an outside agent.
import { i18n } from "@lingui/core";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { getHandoffAsk, hostHandoff, subscribeHandoff } from "./agentHandoff";

/** The dialog to place in the screen that sends; the same shape as useSelfEditConfirm. */
export function useAgentHandoffConfirm(): ReactNode {
  const ask = useSyncExternalStore(subscribeHandoff, getHandoffAsk, getHandoffAsk);
  useEffect(hostHandoff, []);
  if (!ask) return null;
  const values = { provider: ask.provider };
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) ask.answer(false); }}>
      <AlertDialogContent data-testid="agent-handoff">
        <AlertDialogHeader>
          <AlertDialogTitle>{i18n._({ id: "Send this chat to {provider}?", message: "Send this chat to {provider}?", values })}</AlertDialogTitle>
          <AlertDialogDescription>{i18n._({ id: "The conversation so far will leave your home and go to {provider}, along with your new message.", message: "The conversation so far will leave your home and go to {provider}, along with your new message.", values })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => ask.answer(false)}>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
          <AlertDialogAction onClick={() => ask.answer(true)}>{i18n._({ id: "Send to {provider}", message: "Send to {provider}", values })}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
