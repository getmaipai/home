// CODE-MODE-CONFIRM: switching a session to "edits by itself" is or to Full access lets the agent act on its own, so each takes a second yes. The other modes apply at once.
import { i18n } from "@lingui/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { codeApi, type CodeSession } from "./codeApi";

const DEFAULT_WARNING = "Edit files and run commands in this folder without asking each time. It cannot leave the folder, and the network stays off.";

/** Picks a composer mode: "ask" and "plan" land right away, "auto_edit" and "full_access" wait for the person's yes in a confirm dialog. */
/** `ask` is `pick` for a caller that has more to do: it resolves true once the level is set, false when the person kept asking or it failed. */
export function useSelfEditConfirm(apply: (mode: CodeSession["mode"]) => unknown): { pick: (mode: CodeSession["mode"]) => void; ask: (mode: CodeSession["mode"]) => Promise<boolean>; dialog: ReactNode } {
  const [asking, setAsking] = useState<"auto_edit" | "full_access" | "unattended" | null>(null);
  // CODE-03: the hub words the network line (off, or the sites an admin allowed once the engine enforces them). An empty or failed answer keeps the plain text.
  const [warning, setWarning] = useState<string | null>(null);
  const waiting = useRef<((done: boolean) => void) | null>(null);
  const answer = (done: boolean) => { waiting.current?.(done); waiting.current = null; };
  useEffect(() => {
    if (!asking) return;
    let live = true;
    setWarning(null);
    codeApi.modes().then((reply) => { const text = reply?.modes?.find((mode) => mode.id === asking)?.warning; if (live && typeof text === "string" && text !== DEFAULT_WARNING) setWarning(text); }).catch(() => undefined);
    return () => { live = false; };
  }, [asking]);

  function pick(mode: CodeSession["mode"]) {
    answer(false);
    if (mode === "auto_edit" || mode === "full_access" || mode === "unattended") setAsking(mode);
    else apply(mode);
  }

  function ask(mode: CodeSession["mode"]): Promise<boolean> {
    if (mode !== "auto_edit" && mode !== "full_access" && mode !== "unattended") return Promise.resolve(apply(mode)).then((done) => done !== false);
    pick(mode);
    return new Promise<boolean>((resolve) => { waiting.current = resolve; });
  }

  return {
    pick,
    ask,
    dialog: (
      <AlertDialog open={asking !== null} onOpenChange={(open) => { if (!open) { setAsking(null); answer(false); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking === "unattended" ? i18n._({ id: "Let it work alone?", message: "Let it work alone?" }) : asking === "full_access" ? i18n._({ id: "Allow full access?", message: "Allow full access?" }) : i18n._({ id: "Allow edits by itself?", message: "Allow edits by itself?" })}</AlertDialogTitle>
            <AlertDialogDescription>{warning
              ? `${warning} ${i18n._({ id: "Your Allow is recorded. You can switch back at any time.", message: "Your Allow is recorded. You can switch back at any time." })}`
              : asking === "unattended"
              ? i18n._({ id: "It edits files in this folder by itself on its own branch, and asks before every command. It never pushes. Your Allow is recorded.", message: "It edits files in this folder by itself on its own branch, and asks before every command. It never pushes. Your Allow is recorded." })
              : asking === "full_access"
              ? i18n._({ id: "Full access lets the agent run any command without asking.", message: "Full access lets the agent run any command without asking." })
              : i18n._({ id: "Edit files and run commands in this folder without asking each time. It cannot leave the folder, and the network stays off. Your Allow is recorded. You can switch back at any time.", message: "Edit files and run commands in this folder without asking each time. It cannot leave the folder, and the network stays off. Your Allow is recorded. You can switch back at any time." })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Keep asking", message: "Keep asking" })}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const resolve = waiting.current; waiting.current = null; if (asking) void Promise.resolve(apply(asking)).then((done) => resolve?.(done !== false)); setAsking(null); }}>{i18n._({ id: "Allow", message: "Allow" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
