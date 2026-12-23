// CODE-MODE-CONFIRM: switching a session to "edits by itself" is the one mode change that touches files and runs commands on its own, so it takes a second yes. The other two modes apply at once.
import { i18n } from "@lingui/core";
import { useEffect, useState, type ReactNode } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { codeApi, type CodeSession } from "./codeApi";

const DEFAULT_WARNING = "Edit files and run commands in this workspace without asking each time. It cannot leave the workspace folder, and the network stays off.";

/** Picks a composer mode: "ask" and "plan" land right away, "auto_edit" waits for the person's yes in a confirm dialog. */
export function useSelfEditConfirm(apply: (mode: CodeSession["mode"]) => void): { pick: (mode: CodeSession["mode"]) => void; dialog: ReactNode } {
  const [asking, setAsking] = useState(false);
  // CODE-03: the hub words the network line (off, or the sites an admin allowed once the engine enforces them). An empty or failed answer keeps the plain text.
  const [warning, setWarning] = useState<string | null>(null);
  useEffect(() => {
    if (!asking) return;
    let live = true;
    codeApi.modes().then((reply) => { const text = reply?.modes?.find((mode) => mode.id === "auto_edit")?.warning; if (live && typeof text === "string" && text !== DEFAULT_WARNING) setWarning(text); }).catch(() => undefined);
    return () => { live = false; };
  }, [asking]);

  function pick(mode: CodeSession["mode"]) {
    if (mode === "auto_edit") setAsking(true);
    else apply(mode);
  }

  return {
    pick,
    dialog: (
      <AlertDialog open={asking} onOpenChange={(open) => { if (!open) setAsking(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{i18n._({ id: "Allow edits by itself?", message: "Allow edits by itself?" })}</AlertDialogTitle>
            <AlertDialogDescription>{warning
              ? `${warning} ${i18n._({ id: "Your Allow is recorded. You can switch back at any time.", message: "Your Allow is recorded. You can switch back at any time." })}`
              : i18n._({ id: "Edit files and run commands in this workspace without asking each time. It cannot leave the workspace folder, and the network stays off. Your Allow is recorded. You can switch back at any time.", message: "Edit files and run commands in this workspace without asking each time. It cannot leave the workspace folder, and the network stays off. Your Allow is recorded. You can switch back at any time." })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Keep asking", message: "Keep asking" })}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { apply("auto_edit"); setAsking(false); }}>{i18n._({ id: "Allow", message: "Allow" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
