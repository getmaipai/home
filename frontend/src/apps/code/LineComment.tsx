// P3-FO-17-LINECOMMENT: a comment on one diff line in the Changes tab. The kit CodeDiff reports (path, line); a small kit Dialog with a kit Textarea takes
// the person's words, and Send posts ONE message to the session through the existing send call (it joins the queue while the worker is busy).
// Hub sessions are the person's own, so the only gate is an archived session, which takes no new messages.
import { i18n } from "@lingui/core";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { codeApi, type CodeSession } from "./codeApi";
import { codeErrorLine } from "./codeShared";

/** The exact message the worker receives: the first line names the file and line, then the person's text. */
export const lineCommentText = (path: string, line: number, text: string) => `Comment on ${path}, line ${line}:\n${text.trim()}`;

export function useLineComment(session: CodeSession): { onLineComment: ((path: string, line: number) => void) | undefined; commentLabel: (line: number) => string; dialog: ReactNode } {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<{ path: string; line: number } | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const archived = session.state === "archived" || Boolean(session.archived_at);
  const close = () => { setTarget(null); setText(""); setError(""); };
  const send = async () => {
    if (!target || !text.trim() || sending) return;
    setSending(true); setError("");
    try {
      await codeApi.send(session.id, lineCommentText(target.path, target.line, text));
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", session.id] }), queryClient.invalidateQueries({ queryKey: ["code-messages", session.id] })]);
      close();
    } catch (problem) {
      setError(codeErrorLine(problem, i18n._({ id: "Could not send your comment. Check your connection, then try again.", message: "Could not send your comment. Check your connection, then try again." })));
    } finally { setSending(false); }
  };
  const dialog = archived ? null : <Dialog open={target !== null} onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent size="sm">
      <DialogHeader>
        <DialogTitle>{i18n._({ id: "Comment on a line", message: "Comment on a line" })}</DialogTitle>
        <DialogDescription>{target ? i18n._({ id: "{path}, line {line}", message: "{path}, line {line}", values: { path: target.path, line: target.line } }) : ""}</DialogDescription>
      </DialogHeader>
      <Textarea value={text} onChange={(event) => setText(event.target.value)} aria-label={i18n._({ id: "Your comment", message: "Your comment" })} />
      {error ? <ErrorState title={error} retrying={sending} onRetry={() => void send()} layout="inline" /> : null}
      <DialogFooter>
        <Button variant="ghost" onClick={close}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
        <Button disabled={sending || !text.trim()} onClick={() => void send()}>{i18n._({ id: "Send", message: "Send" })}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
  return {
    onLineComment: archived ? undefined : (path, line) => setTarget({ path, line }),
    commentLabel: (line) => i18n._({ id: "Comment on line {line}", message: "Comment on line {line}", values: { line } }),
    dialog,
  };
}
