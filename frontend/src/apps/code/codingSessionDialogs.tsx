import { useEffect, useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { DestructiveConfirm } from "@maipai/ui/src/primitives/DestructiveConfirm";
import { i18n } from "@lingui/core";
import { codeApi } from "@/apps/code/codeApi";
import { errorLine } from "@/lib/hubReachability";
import { ApiError } from "@/lib/api";

export const START_HELPER_EVENT = "maipai:start-helper";
export type SessionAction = "end" | "delete" | null;

const KIND_NAMES: Record<string, string> = { local: "Local", "claude-code": "Claude Code", codex: "Codex", "claude-api": "Claude API" };

/** End or delete the open coding session (header menu), and the "Start a helper" confirm the Helper menu opens. Coding chats only. */
export function CodingSessionDialogs({ sessionId, action, onActionClose, onGone }: { sessionId: string; action: SessionAction; onActionClose: () => void; onGone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [helperKind, setHelperKind] = useState<string | null>(null);
  const [brief, setBrief] = useState("");

  useEffect(() => {
    const onStart = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; kind?: string }>).detail;
      if (detail?.sessionId !== sessionId || !detail.kind) return;
      setBrief(""); setError(null); setHelperKind(detail.kind);
    };
    window.addEventListener(START_HELPER_EVENT, onStart);
    return () => window.removeEventListener(START_HELPER_EVENT, onStart);
  }, [sessionId]);

  // The hub's refusal says what to do (not signed in, not turned on, the helper limit), so it is shown; a missing route is an older hub.
  const run = async (work: () => Promise<unknown>, done: () => void, failure: string) => {
    setBusy(true); setError(null);
    try { await work(); done(); } catch (error) { setError(error instanceof ApiError && error.status === 404 ? failure : errorLine(error, failure)); } finally { setBusy(false); }
  };

  return (
    <>
      {action === "end" ? (
        <DestructiveConfirm
          message={i18n._({ id: "End this session?", message: "End this session?" })}
          detail={i18n._({ id: "Work stops now. Chat and files stay.", message: "Work stops now. Chat and files stay." })}
          confirmLabel={i18n._({ id: "End session", message: "End session" })}
          busyLabel={i18n._({ id: "Ending", message: "Ending" })}
          cancelLabel={i18n._({ id: "Keep going", message: "Keep going" })}
          busy={busy}
          onConfirm={() => void run(() => codeApi.stop(sessionId), onActionClose, i18n._({ id: "The session did not end. Try again.", message: "The session did not end. Try again." }))}
          onCancel={onActionClose}
        />
      ) : null}
      {action === "delete" ? (
        <DestructiveConfirm
          message={i18n._({ id: "Delete this session?", message: "Delete this session?" })}
          detail={i18n._({ id: "Goes to Trash with its changes. The chat stays.", message: "Goes to Trash with its changes. The chat stays." })}
          confirmLabel={i18n._({ id: "Delete session", message: "Delete session" })}
          busyLabel={i18n._({ id: "Deleting", message: "Deleting" })}
          cancelLabel={i18n._({ id: "Keep it", message: "Keep it" })}
          busy={busy}
          onConfirm={() => void run(() => codeApi.remove(sessionId), () => { onActionClose(); onGone(); }, i18n._({ id: "The session was not deleted. Try again.", message: "The session was not deleted. Try again." }))}
          onCancel={onActionClose}
        />
      ) : null}
      {error ? <p role="alert" className="sr-only">{error}</p> : null}
      <Dialog open={helperKind !== null} onOpenChange={(open) => { if (!open && !busy) setHelperKind(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{i18n._({ id: "Start a helper", message: "Start a helper" })}</DialogTitle>
            <DialogDescription>{i18n._({ id: "{name} takes a side task, reports back.", message: "{name} takes a side task, reports back.", values: { name: KIND_NAMES[helperKind ?? ""] ?? helperKind } })}</DialogDescription>
          </DialogHeader>
          <Input value={brief} onChange={(e) => setBrief(e.target.value)} aria-label={i18n._({ id: "What should the helper do?", message: "What should the helper do?" })} placeholder={i18n._({ id: "What should the helper do?", message: "What should the helper do?" })} />
          {error && helperKind ? <p role="alert" className="text-supporting text-muted-foreground">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setHelperKind(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
            <Button type="button" disabled={busy || !brief.trim()} onClick={() => void run(() => codeApi.startHelper(sessionId, helperKind!, brief.trim()), () => setHelperKind(null), i18n._({ id: "This hub cannot start helpers yet. Update Home and try again.", message: "This hub cannot start helpers yet. Update Home and try again." }))}>{busy ? i18n._({ id: "Starting", message: "Starting" }) : i18n._({ id: "Start helper", message: "Start helper" })}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
