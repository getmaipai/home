// CODE-PR-06: one short fact in the session's footer row ("Checks failed" / "Checks passed"), shown only once the checks have a verdict. Reads the same card as the Changes tab.
import { i18n } from "@lingui/core";
import type { CodeSession } from "./codeApi";
import { useChecksCard } from "./useChecksCard";

export function ChecksFact({ session }: { session: CodeSession }) {
  const pr = session.pull_request as (NonNullable<CodeSession["pull_request"]> & { checks?: { state: string } }) | null | undefined;
  const card = useChecksCard(session.id, pr?.number);
  const state = card ? (card.status === "stopped" ? "unknown" : card.state) : pr?.checks?.state;
  if (!pr || (state !== "failing" && state !== "passing")) return null;
  return <span data-slot="code-checks-fact" data-fact="checks" className="whitespace-nowrap text-supporting text-muted-foreground">{state === "failing" ? i18n._({ id: "Checks failed", message: "Checks failed" }) : i18n._({ id: "Checks passed", message: "Checks passed" })}</span>;
}
