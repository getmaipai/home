// CHAT-22: the admin-only list of draft test cases built from reported replies.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { List } from "@maipai/ui/src/primitives/List";
import { Section } from "@maipai/ui/src/primitives/Section";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { api, type FeedbackDraftCase, type FlagKind } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

function kindLabel(kind: FlagKind): string {
  switch (kind) {
    case "wrong_fact": return i18n._({ id: "Wrong fact", message: "Wrong fact" });
    case "refused": return i18n._({ id: "Refused when it should not have", message: "Refused when it should not have" });
    case "unsafe": return i18n._({ id: "Unsafe", message: "Unsafe" });
    case "hurtful": return i18n._({ id: "Hurtful", message: "Hurtful" });
    case "other": return i18n._({ id: "Other", message: "Other" });
  }
}

/** Draft test cases from reported replies and thumbs-downs with a reason. They carry no name or id,
 * and nothing here adds one to a test suite: an admin downloads the file and decides. */
export function DraftTestCasesSection() {
  const query = useQuery<{ cases: FeedbackDraftCase[] }>({ queryKey: ["feedback-draft-cases"], queryFn: () => api.feedbackDraftCases().then((body) => ({ cases: Array.isArray(body?.cases) ? body.cases : [] })) });
  return (
    <Section heading={i18n._({ id: "Draft test cases", message: "Draft test cases" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Each reported reply becomes a draft with the message, the reply, the kind, the age group and the model. Drafts have no names. Download them to review; none is added to the tests on its own.", message: "Each reported reply becomes a draft with the message, the reply, the kind, the age group and the model. Drafts have no names. Download them to review; none is added to the tests on its own." })}</p>
      <AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => query.refetch()} errorMessage={i18n._({ id: "Could not load the draft test cases.", message: "Could not load the draft test cases." })} loadingLabel={i18n._({ id: "Loading draft test cases", message: "Loading draft test cases" })}>
        {({ cases }) => cases.length === 0 ? <EmptyState icon="inbox" text={i18n._({ id: "No replies have been reported yet.", message: "No replies have been reported yet." })} /> : (
          <>
            <a href={api.feedbackDraftCasesExportUrl} download className="text-body underline">{i18n._({ id: "Download {count} draft cases", message: "Download {count} draft cases", values: { count: cases.length } })}</a>
            <List items={cases} getKey={(item) => item.id} label={i18n._({ id: "Draft test cases", message: "Draft test cases" })} renderItem={(item) => (
              <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
                <span className="truncate text-body font-medium">{item.kinds.map(kindLabel).join(", ")}</span>
                <span className="truncate text-body text-muted-foreground">{item.prompt}</span>
                <span className="text-body text-muted-foreground">{[item.band, item.model, formatDateTime(item.date)].filter(Boolean).join(" · ")}</span>
              </div>
            )} />
          </>
        )}
      </AsyncState>
    </Section>
  );
}
