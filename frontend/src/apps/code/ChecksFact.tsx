// CODE-PR-06: one short fact in the session's footer row ("Checks failed" / "Checks passed"), shown only once the checks have a verdict. Reads the same card as the Changes tab.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import type { CodeSession } from "./codeApi";
import { pullRequestChecksApi } from "./pullRequestChecksApi";

export function ChecksFact({ session }: { session: CodeSession }) {
  const pr = session.pull_request as (NonNullable<CodeSession["pull_request"]> & { checks?: { state: string } }) | null | undefined;
  const card = useQuery({ queryKey: ["code-pr-checks", session.id, pr?.number, session.last_activity_at], queryFn: () => pullRequestChecksApi.latest(session.id, pr!.number), enabled: !!pr, retry: false });
  const state = card.data ? (card.data.status === "stopped" ? "unknown" : card.data.state) : pr?.checks?.state;
  if (!pr || (state !== "failing" && state !== "passing")) return null;
  return <span data-slot="code-checks-fact" data-fact="checks" className="whitespace-nowrap text-supporting text-muted-foreground">{state === "failing" ? i18n._({ id: "Checks failed", message: "Checks failed" }) : i18n._({ id: "Checks passed", message: "Checks passed" })}</span>;
}
