import { i18n } from "@lingui/core";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { api, type MadeItem } from "@/lib/api";
import { formatRelative } from "@maipai/ui/src/relativeTime";
import { leadIcon } from "@/shell/activityRows";
import { PageHeading } from "@/shell/PageHeading";
import { useTabItem } from "@/shell/tabIdentity";

// MADE-FOR-YOU-01: what Home made while you were away, one card each with where it came from, when, and Open.
export const MADE_QUERY_KEY = ["made-for-you"];

const originLine = (item: MadeItem): string => {
  const when = formatRelative(item.created_at);
  return item.origin === "task"
    ? i18n._({ id: "From a scheduled task, {when}", message: "From a scheduled task, {when}", values: { when } })
    : i18n._({ id: "From an errand, {when}", message: "From an errand, {when}", values: { when } });
};

const hrefOf = (item: MadeItem): string => "conversation_id" in item.open ? `/chat?conversation=${encodeURIComponent(item.open.conversation_id)}` : `/activity/tasks/${encodeURIComponent(item.open.errand_id)}`;

export function MadePage() {
  useTabItem(i18n._({ id: "Made for you", message: "Made for you" }));
  const navigate = useNavigate();
  const query = useQuery({ queryKey: MADE_QUERY_KEY, queryFn: api.madeForYou, retry: false });
  const items = query.data?.items ?? [];
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-6" data-testid="made-page">
      <header className="flex items-center justify-between gap-3">
        <PageHeading eyebrow={i18n._({ id: "Your Home", message: "Your Home" })}>{i18n._({ id: "Made for you", message: "Made for you" })}</PageHeading>
      </header>
      <AsyncState data={query.data} error={query.isError} onRetry={() => void query.refetch()}>
        {() => items.length === 0 ? (
          <StatusCard kind="info" stateWord={i18n._({ id: "Good to know", message: "Good to know" })} title={i18n._({ id: "Nothing made yet", message: "Nothing made yet" })} line={i18n._({ id: "Tasks that read pages come back as a report with their sources.", message: "Tasks that read pages come back as a report with their sources." })} icon={leadIcon("done")} />
        ) : (
          <ul className="flex flex-col gap-3">
            {items.map((item) => (
              <li key={item.id}>
                <StatusCard kind="done" tone="neutral" stateWord={i18n._({ id: "Done", message: "Done" })} title={item.title} line={originLine(item)} icon={leadIcon("done")} action={{ label: i18n._({ id: "Open", message: "Open" }), onSelect: () => navigate(hrefOf(item)), tone: "primary" }} />
              </li>
            ))}
          </ul>
        )}
      </AsyncState>
    </div>
  );
}
