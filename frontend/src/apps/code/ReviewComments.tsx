// CODE-PR-08: the git host's review comments in the Changes tab. A comment whose line is in the diff shows right under that line (the kit CodeDiff's renderLineNote slot);
// one whose line is not in the diff stays in a short list under the file, marked "Line N". The host's words are outside text: author and body are rendered as plain text
// (never markup, never a link). Quiet by design: no pull request, no comments, or any refusal or failure shows nothing and no error, because a review comment is a bonus
// beside the diff. One query per session (the list is shared by every file).
import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import type { DiffLine } from "@maipai/ui/src/elements/code-diff";
import type { CodeSession } from "./codeApi";
import { reviewCommentsApi, type ReviewComment, type ReviewComments as ReviewCommentsData } from "./reviewCommentsApi";

/** The session's review comments (undefined until read, and for a session with no pull request or on any refusal). */
export function useReviewComments(session: CodeSession): ReviewCommentsData | undefined {
  const hasPull = Boolean(session.pull_request);
  const query = useQuery({ queryKey: ["code-review-comments", session.id, session.pull_request?.number ?? 0], queryFn: () => reviewCommentsApi.list(session.id), enabled: hasPull, retry: false, staleTime: 0, refetchOnMount: "always" }); // a reopened Changes tab reads the host again; still no polling
  return hasPull ? query.data : undefined;
}

const sideOf = (c: ReviewComment): "old" | "new" => (c.side === "left" ? "old" : "new");
const sameLine = (c: ReviewComment, line: number, side: "old" | "new") => c.line === line && sideOf(c) === side;

function CommentRow({ c, withLine }: { c: ReviewComment; withLine: boolean }) {
  return <div className="flex flex-col gap-1 border-s-2 border-border ps-3" data-slot="review-comment">
    <span className="flex flex-wrap items-center gap-2 text-body text-muted-foreground">
      {withLine && c.line ? <span className="tabular-nums">{i18n._({ id: "Line {line}", message: "Line {line}", values: { line: c.line } })}</span> : null}
      <span className="font-semibold text-foreground">{c.author}</span>
      {c.outdated ? <Badge variant="outline">{i18n._({ id: "Outdated", message: "Outdated" })}</Badge> : null}
      {c.resolved ? <Badge variant="outline">{i18n._({ id: "Resolved", message: "Resolved" })}</Badge> : null}
    </span>
    <p className="whitespace-pre-wrap break-words text-body">{c.body}</p>
  </div>;
}

/** The CodeDiff `renderLineNote` callback: the comments on that line and side, or nothing. */
export function reviewLineNote(data: ReviewCommentsData | undefined): ((line: { path: string; line: number; side: "old" | "new" }) => ReactNode) | undefined {
  if (!data || data.comments.length === 0) return undefined;
  return (l) => {
    const here = data.comments.filter((c) => c.path === l.path && sameLine(c, l.line, l.side));
    return here.length === 0 ? null : <div className="flex w-full flex-col gap-2">{here.map((c, i) => <CommentRow key={`${c.created_at}-${i}`} c={c} withLine={false} />)}</div>;
  };
}

/** Under one file's diff: the partial-load line, and the comments whose line is not shown in the diff (each marked with its line). */
export function ReviewComments({ data, path, lines }: { data: ReviewCommentsData | undefined; path: string; lines: readonly DiffLine[] }) {
  const partial = data?.partial === true;
  const shown = (c: ReviewComment) => lines.some((l, i) => (l.line ?? i + 1) === c.line && (l.kind === "removed" ? "old" : "new") === sideOf(c));
  const loose = (data?.comments ?? []).filter((c) => c.path === path && !shown(c)).sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  if (!data || (loose.length === 0 && !partial)) return null;
  return <ul className="flex flex-col gap-2 px-4 pt-2" data-slot="review-comments" aria-label={i18n._({ id: "Review comments", message: "Review comments" })}>
    {partial ? <li className="text-body text-muted-foreground" data-slot="review-comments-partial">{i18n._({ id: "Some comments did not load. Try again.", message: "Some comments did not load. Try again." })}</li> : null}
    {loose.map((c, i) => <li key={`${c.line}-${c.created_at}-${i}`}><CommentRow c={c} withLine /></li>)}
  </ul>;
}
