// P3-FO-17-LINECOMMENT: a comment on one diff line in the Changes tab. The kit CodeDiff reports (path, line); a small kit Dialog with a kit Textarea takes
// the person's words, and Send posts ONE message to the session through the existing send call (it joins the queue while the worker is busy).
// Hub sessions are the person's own, so the only gate is an archived session, which takes no new messages.
import { i18n } from "@lingui/core";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { Stack } from "./layout";
import { codeApi, type CodeSession } from "./codeApi";
import { codeErrorLine } from "./codeShared";

/** The exact message the worker receives: the first line names the file and line, then the person's text. */
export const lineCommentText = (path: string, line: number, text: string) => `Comment on ${path}, line ${line}:\n${text.trim()}`;

type Waiting = { path: string; line: number; text: string };
// Comments waiting to be sent, per session, so they survive switching tabs in the side pane.
const waiting = new Map<string, Waiting[]>();
const listeners = new Set<() => void>();
const NONE: Waiting[] = [];
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function setWaiting(sessionId: string, next: Waiting[]) {
  if (next.length) waiting.set(sessionId, next); else waiting.delete(sessionId);
  listeners.forEach((listener) => listener());
}

export function useLineComment(session: CodeSession): { onLineComment: ((path: string, line: number) => void) | undefined; commentLabel: (line: number) => string; dialog: ReactNode; review: ReactNode } {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<{ path: string; line: number } | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const archived = session.state === "archived" || Boolean(session.archived_at);
  const close = () => { setTarget(null); setText(""); setError(""); };
  const comments = useSyncExternalStore(subscribe, () => waiting.get(session.id) ?? NONE);
  const post = async (message: string, done: () => void) => {
    if (sending) return;
    setSending(true); setError("");
    try {
      await codeApi.send(session.id, message);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", session.id] }), queryClient.invalidateQueries({ queryKey: ["code-messages", session.id] })]);
      done();
    } catch (problem) {
      setError(codeErrorLine(problem, i18n._({ id: "Could not send your comment. Check your connection, then try again.", message: "Could not send your comment. Check your connection, then try again." })));
    } finally { setSending(false); }
  };
  const send = () => { if (target && text.trim()) void post(lineCommentText(target.path, target.line, text), close); };
  const keep = () => {
    if (!target || !text.trim()) return;
    setWaiting(session.id, [...comments, { ...target, text: text.trim() }]);
    close();
  };
  const sendReview = () => {
    const batch = comments;
    if (batch.length) void post(batch.map((c) => lineCommentText(c.path, c.line, c.text)).join("\n\n"), () => setWaiting(session.id, (waiting.get(session.id) ?? []).filter((c) => !batch.includes(c))));
  };
  const review = archived || comments.length === 0 ? null : <Stack gap="tight" data-slot="code-review-batch">
    {comments.map((c, index) => <div key={index} className="flex items-start gap-2">
      <p className="min-w-0 flex-1 text-body break-words"><span className="font-mono text-muted-foreground">{c.path}:{c.line}</span> {c.text}</p>
      <Button variant="ghost" size="sm" aria-label={i18n._({ id: "Remove comment on {path}, line {line}", message: "Remove comment on {path}, line {line}", values: { path: c.path, line: c.line } })} onClick={() => setWaiting(session.id, comments.filter((other) => other !== c))}>{i18n._({ id: "Remove", message: "Remove" })}</Button>
    </div>)}
    {error && target === null ? <ErrorState title={error} retrying={sending} onRetry={sendReview} layout="inline" /> : null}
    <Button disabled={sending} onClick={sendReview}>{i18n._({ id: "{count, plural, one {Send # comment} other {Send # comments}}", message: "{count, plural, one {Send # comment} other {Send # comments}}", values: { count: comments.length } })}</Button>
  </Stack>;
  const dialog = archived ? null : <Dialog open={target !== null} onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent size="sm">
      <DialogHeader>
        <DialogTitle>{i18n._({ id: "Comment on a line", message: "Comment on a line" })}</DialogTitle>
        <DialogDescription>{target ? i18n._({ id: "{path}, line {line}", message: "{path}, line {line}", values: { path: target.path, line: target.line } }) : ""}</DialogDescription>
      </DialogHeader>
      <Textarea value={text} onChange={(event) => setText(event.target.value)} aria-label={i18n._({ id: "Your comment", message: "Your comment" })} />
      {error ? <ErrorState title={error} retrying={sending} onRetry={send} layout="inline" /> : null}
      <DialogFooter>
        <Button variant="ghost" onClick={close}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
        <Button variant="outline" disabled={sending || !text.trim()} onClick={keep}>{i18n._({ id: "Add to review", message: "Add to review" })}</Button>
        <Button disabled={sending || !text.trim()} onClick={send}>{i18n._({ id: "Send", message: "Send" })}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
  return {
    onLineComment: archived ? undefined : (path, line) => setTarget({ path, line }),
    commentLabel: (line) => i18n._({ id: "Comment on line {line}", message: "Comment on line {line}", values: { line } }),
    dialog,
    review,
  };
}
