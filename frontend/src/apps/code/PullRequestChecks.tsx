// CODE-PR-06 (docs/design/code-pr-ci-loop-2026-12-25.md sections 2 and 4): the Changes tab's pull request row and the checks of its head. Kit `Status` with a word of our own
// for every state (architect condition 4), never the kit's default label. The actions: Fix it and Not now on a failed card, Check again once Home stopped watching.
import { useRef, useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { Status, StatusIndicator, StatusLabel, type StatusKind } from "@maipai/ui/src/ui/status";
import { codeErrorLine } from "./codeShared";
import type { CodeSession } from "./codeApi";
import { Stack } from "./layout";
import { AutoFixSwitch } from "./AutoFixSwitch";
import { pullRequestChecksApi, type CheckItem } from "./pullRequestChecksApi";

type Overall = "none" | "pending" | "passing" | "failing" | "unknown" | "stopped";

const look = (state: CheckItem["state"] | Overall): { kind: StatusKind; word: string } => {
  switch (state) {
    case "passing": return { kind: "online", word: i18n._({ id: "Passed", message: "Passed" }) };
    case "skipped": return { kind: "online", word: i18n._({ id: "Skipped", message: "Skipped" }) };
    case "failing": return { kind: "offline", word: i18n._({ id: "Failed", message: "Failed" }) };
    case "pending": return { kind: "maintenance", word: i18n._({ id: "Running", message: "Running" }) };
    case "none": return { kind: "maintenance", word: i18n._({ id: "No checks", message: "No checks" }) };
    case "stopped": return { kind: "degraded", word: i18n._({ id: "Not watching", message: "Not watching" }) };
    default: return { kind: "degraded", word: i18n._({ id: "Not read", message: "Not read" }) };
  }
};

const checkStatus = (state: CheckItem["state"] | Overall) => {
  const { kind, word } = look(state);
  return <Status status={kind}><StatusIndicator status={kind} ping={false} /><StatusLabel>{word}</StatusLabel></Status>;
};

/** Only an https address becomes a link; anything else (http, javascript:, a malformed value) is shown as text. */
const safeHttps = (value: string | undefined): string | null => {
  if (!value) return null;
  try { return new URL(value).protocol === "https:" ? value : null; } catch { return null; }
};

const stateWord = (pr: NonNullable<CodeSession["pull_request"]> & { state?: string }): string =>
  pr.state === "merged" ? i18n._({ id: "Merged", message: "Merged" }) : pr.state === "closed" ? i18n._({ id: "Closed", message: "Closed" })
    : pr.draft ? i18n._({ id: "Draft", message: "Draft" }) : i18n._({ id: "Open", message: "Open" });

export function PullRequestChecks({ session }: { session: CodeSession }) {
  const pr = session.pull_request as (NonNullable<CodeSession["pull_request"]> & { state?: string; checks?: { state: Overall; items: CheckItem[] } }) | null | undefined;
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const guard = useRef(false);
  const card = useQuery({ queryKey: ["code-pr-checks", session.id, pr?.number, session.last_activity_at], queryFn: () => pullRequestChecksApi.latest(session.id, pr!.number), enabled: !!pr, retry: false });
  if (!pr) return null;

  const latest = card.data ?? null;
  const overall: Overall = latest ? (latest.status === "stopped" ? "stopped" : latest.state) : (pr.checks?.state ?? "unknown");
  const items = latest ? latest.items : (pr.checks?.items ?? []);
  const href = safeHttps(pr.url);
  const label = i18n._({ id: "Pull request #{number}", message: "Pull request #{number}", values: { number: pr.number } });

  const act = async (run: () => Promise<unknown>, fallback: string) => {
    if (guard.current) return;
    guard.current = true; setPending(true); setError("");
    try { await run(); }
    catch (problem) { setError(codeErrorLine(problem, fallback)); }
    finally {
      guard.current = false; setPending(false);
      await Promise.all(["code-pr-checks", "code-session", "code-messages"].map((key) => queryClient.invalidateQueries({ queryKey: [key, session.id] })));
    }
  };
  const fix = () => void act(() => pullRequestChecksApi.fix(session.id), i18n._({ id: "Could not start the fix. Wait a moment, then tap Fix it again.", message: "Could not start the fix. Wait a moment, then tap Fix it again." }));
  const dismiss = () => void act(() => pullRequestChecksApi.dismiss(session.id), i18n._({ id: "Could not set that aside. Try Not now again.", message: "Could not set that aside. Try Not now again." }));
  const recheck = () => void act(() => pullRequestChecksApi.recheck(session.id), i18n._({ id: "Could not check again. Check your git connection in Settings, then tap Check again.", message: "Could not check again. Check your git connection in Settings, then tap Check again." }));

  return <Stack gap="tight" data-slot="code-pull-request">
    <div className="flex flex-wrap items-center gap-2" data-slot="code-pull-request-row">
      {href ? <a className="text-body font-semibold underline" href={href} target="_blank" rel="noopener noreferrer">{label}</a> : <span className="text-body font-semibold">{label}</span>}
      <span className="min-w-0 flex-1 truncate text-body text-muted-foreground">{session.title}</span>
      <Badge variant="outline">{stateWord(pr)}</Badge>
    </div>
    {overall === "none" || overall === "stopped" ? checkStatus(overall) : null}
    {items.length > 0 ? <ul className="flex flex-col" data-slot="code-checks">
      {items.map((item) => {
        const link = safeHttps(item.link);
        return <li key={item.name} className="flex items-center justify-between gap-2 border-b border-border py-1 last:border-b-0">
          {link ? <a className="min-w-0 truncate text-body underline" href={link} target="_blank" rel="noopener noreferrer">{item.name}</a> : <span className="min-w-0 truncate text-body">{item.name}</span>}
          {checkStatus(item.state)}
        </li>;
      })}
    </ul> : null}
    {latest?.status === "stopped" ? <div className="flex flex-col gap-2">
      <p className="text-body text-muted-foreground">{latest.message ?? i18n._({ id: "Home stopped watching the checks. Tap Check again once your git connection is fixed.", message: "Home stopped watching the checks. Tap Check again once your git connection is fixed." })}</p>
      <div><Button size="sm" variant="outline" disabled={pending} onClick={recheck}>{i18n._({ id: "Check again", message: "Check again" })}</Button></div>
    </div> : null}
    {latest?.status === "waiting" && latest.state === "failing" ? <div className="flex items-center gap-2">
      <Button size="sm" disabled={pending} onClick={fix}>{i18n._({ id: "Fix it", message: "Fix it" })}</Button>
      <Button size="sm" variant="ghost" disabled={pending} onClick={dismiss}>{i18n._({ id: "Not now", message: "Not now" })}</Button>
    </div> : null}
    <AutoFixSwitch sessionId={session.id} note={latest?.status === "info" ? latest.message : undefined} />
    {error ? <ErrorState title={error} retrying={false} /> : null}
  </Stack>;
}
