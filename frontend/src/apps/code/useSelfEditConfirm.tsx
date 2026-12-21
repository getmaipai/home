// CODE-MODE-CONFIRM: switching a session to "edits by itself" is the one mode change that touches files and runs commands on its own, so it takes a second yes. The other two modes apply at once.
import { i18n } from "@lingui/core";
import { useState, type ReactNode } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import type { CodeSession } from "./codeApi";

/** Picks a composer mode: "ask" and "plan" land right away, "auto_edit" waits for the person's yes in a confirm dialog. */
export function useSelfEditConfirm(apply: (mode: CodeSession["mode"]) => void): { pick: (mode: CodeSession["mode"]) => void; dialog: ReactNode } {
  const [asking, setAsking] = useState(false);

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
            <AlertDialogTitle>{i18n._({ id: "Let it edit without asking?", message: "Let it edit without asking?" })}</AlertDialogTitle>
            <AlertDialogDescription>{i18n._({ id: "It will change files and run commands on its own. You can switch back at any time.", message: "It will change files and run commands on its own. You can switch back at any time." })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Not now", message: "Not now" })}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { apply("auto_edit"); setAsking(false); }}>{i18n._({ id: "Yes, let it", message: "Yes, let it" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
