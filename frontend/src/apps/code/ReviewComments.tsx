// CODE-PR-08: the git host's review comments for one file, shown right under that file's diff in the Changes tab. The host's words are outside text: author and body are
// rendered as plain text (never markup, never a link). Quiet by design: no pull request, no comments, or any refusal or failure shows nothing and no error, because a review
// comment is a bonus beside the diff. One query per session (the list is shared by every file). The kit diff takes no per-line content, so each comment names its line.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import type { CodeSession } from "./codeApi";
import { reviewCommentsApi } from "./reviewCommentsApi";

export function ReviewComments({ session, path }: { session: CodeSession; path: string }) {
  const hasPull = Boolean(session.pull_request);
  const query = useQuery({ queryKey: ["code-review-comments", session.id, session.pull_request?.number ?? 0], queryFn: () => reviewCommentsApi.list(session.id), enabled: hasPull, retry: false, staleTime: 60_000 });
  const here = (query.data?.comments ?? []).filter((c) => c.path === path).sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  if (!hasPull || (here.length === 0 && query.data?.partial !== true)) return null;
  const partial = query.data?.partial === true;
  return <ul className="flex flex-col gap-2 px-4 pt-2" data-slot="review-comments" aria-label={i18n._({ id: "Review comments", message: "Review comments" })}>
    {partial ? <li className="text-body text-muted-foreground" data-slot="review-comments-partial">{i18n._({ id: "Some comments could not be read. Try again.", message: "Some comments could not be read. Try again." })}</li> : null}
    {here.map((c, i) => <li key={`${c.line}-${c.created_at}-${i}`} className="flex flex-col gap-1 border-s-2 border-border ps-3" data-slot="review-comment">
      <span className="flex flex-wrap items-center gap-2 text-body text-muted-foreground">
        {c.line ? <span className="tabular-nums">{i18n._({ id: "Line {line}", message: "Line {line}", values: { line: c.line } })}</span> : null}
        <span className="font-semibold text-foreground">{c.author}</span>
        {c.outdated ? <Badge variant="outline">{i18n._({ id: "Outdated", message: "Outdated" })}</Badge> : null}
        {c.resolved ? <Badge variant="outline">{i18n._({ id: "Resolved", message: "Resolved" })}</Badge> : null}
      </span>
      <p className="whitespace-pre-wrap break-words text-body">{c.body}</p>
    </li>)}
  </ul>;
}
