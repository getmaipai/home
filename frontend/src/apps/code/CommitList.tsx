// The commits of the session's branch, under Changes: read only, one opens at a time and its changes are drawn with the same diff as above.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CodeDiff } from "@maipai/ui/src/elements/code-diff";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { Button } from "@maipai/ui/src/ui/button";
import { formatRelative } from "@/lib/format";
import { codeApi, type CodeSession } from "./codeApi";
import { codeErrorLine } from "./codeShared";
import { parseDiff } from "./codeTranscript";
import { Stack } from "./layout";

export function CommitList({ session }: { session: CodeSession }) {
  const [openId, setOpenId] = useState<string | null>(null);
  // A session on a paired computer has no workspace on this hub, so the hub refuses the commits route; do not ask it.
  const onComputer = session.environment_id?.startsWith("cenv-pc") === true;
  const list = useQuery({ queryKey: ["code-commits", session.id, session.last_activity_at], queryFn: () => codeApi.commits(session.id), retry: false, enabled: !onComputer });
  const failed = i18n._({ id: "Could not read the commits. Try again.", message: "Could not read the commits. Try again." });
  // A session with no repository has no commits to speak of, so nothing shows.
  if (list.isError) return <Stack data-slot="code-commits"><ErrorState title={codeErrorLine(list.error, failed)} retrying={list.isFetching} onRetry={() => void list.refetch()} layout="inline" /></Stack>;
  if (!list.data?.available || !list.data.commits?.length) return null;
  return <Stack gap="tight" data-slot="code-commits">
    <h3 className="text-body font-semibold">{i18n._({ id: "Commits", message: "Commits" })}</h3>
    <ul className="flex flex-col">
      {list.data.commits.map((commit) => <li key={commit.id} className="border-b border-border last:border-b-0">
        <Button type="button" variant="ghost" aria-expanded={openId === commit.id} onClick={() => setOpenId(openId === commit.id ? null : commit.id)}>
          <span className="min-w-0 flex-1 truncate text-start">{commit.subject}</span>
          <span className="shrink-0 text-muted-foreground">{formatRelative(commit.at)}</span>
        </Button>
        {openId === commit.id ? <OneCommit session={session} id={commit.id} author={commit.author} /> : null}
      </li>)}
    </ul>
  </Stack>;
}

function OneCommit({ session, id, author }: { session: CodeSession; id: string; author: string }) {
  const one = useQuery({ queryKey: ["code-commit", session.id, id], queryFn: () => codeApi.commit(session.id, id), retry: false });
  const files = Object.entries(parseDiff(one.data?.diff ?? ""));
  return <Stack gap="tight">
    <p className="truncate font-mono text-supporting text-muted-foreground">{id.slice(0, 10)} · {author}</p>
    {one.isError ? <ErrorState title={codeErrorLine(one.error, i18n._({ id: "Could not read that commit. Try again.", message: "Could not read that commit. Try again." }))} retrying={one.isFetching} onRetry={() => void one.refetch()} layout="inline" /> : null}
    {files.map(([path, lines]) => <CodeDiff key={path} wrap filename={path} lines={lines} additions={lines.filter((line) => line.kind === "added").length} deletions={lines.filter((line) => line.kind === "removed").length} />)}
    {one.data && files.length === 0 ? <p className="text-body text-muted-foreground">{i18n._({ id: "This commit has no text changes to show.", message: "This commit has no text changes to show." })}</p> : null}
    {one.data?.truncated ? <p className="text-body text-muted-foreground">{i18n._({ id: "The diff is long, so only the first part is shown.", message: "The diff is long, so only the first part is shown." })}</p> : null}
  </Stack>;
}
