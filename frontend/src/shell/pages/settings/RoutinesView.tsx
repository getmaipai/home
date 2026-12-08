// SCHEDULED-JOBS-01 part C: Settings > Routines, the one list of the signed-in person's own scheduled and standing
// jobs (read-only briefs, mail filters, approved local rules): next run, last result, a pause switch and Delete. An
// owner or admin also hears how many jobs other people at home have, as a count only, never their names. Teens and
// children never reach this view; the hub refuses their calls too.
import { i18n } from "@lingui/core";
import { Fragment } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { Switch } from "@maipai/ui/src/dashboard/components/ui/switch";
import { Button } from "@maipai/ui/src/ui/button";
import { api, isOwnerOrAdminRole, type ScheduledJobView } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";
import { formatDateTime } from "@/lib/format";
import type { SettingsViewProps } from "@/shell/pages/settings/settingsViews";

const KEY = ["scheduled-jobs"] as const;

/** When it runs next, in plain words: paused, unplanned, or a local date and time. */
function nextRunLine(job: ScheduledJobView): string {
  if (job.paused) return i18n._({ id: "Paused", message: "Paused" });
  if (!job.nextRun) return i18n._({ id: "No run planned", message: "No run planned" });
  return i18n._({ id: "Next run {when}", message: "Next run {when}", values: { when: formatDateTime(job.nextRun) } });
}

/** The last result in plain words, never a status code. */
function lastResultLine(result: ScheduledJobView["lastResult"]): string {
  if (result === "ok") return i18n._({ id: "Last run: Done", message: "Last run: Done" });
  if (result === "nothing_new") return i18n._({ id: "Last run: Nothing new", message: "Last run: Nothing new" });
  if (result === "failed") return i18n._({ id: "Last run: Could not finish", message: "Last run: Could not finish" });
  return i18n._({ id: "Has not run yet", message: "Has not run yet" });
}

/** The household count, counts only (rule 6a: never another person's job names). A live-region notice that stays
 * on screen while other people at home have jobs. */
function HouseholdNotice({ others }: { others: number }) {
  return <p role="status" className="text-supporting text-muted-foreground">{i18n._({ id: "{count, plural, one {# scheduled job belongs to another person in your household.} other {# scheduled jobs belong to other people in your household.}}", message: "{count, plural, one {# scheduled job belongs to another person in your household.} other {# scheduled jobs belong to other people in your household.}}", values: { count: others } })}</p>;
}

export function RoutinesView({ person }: SettingsViewProps) {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: api.scheduledJobs });
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });
  const pauseAction = useHubMutation({
    verb: "pause or resume this job",
    mutationFn: async (input: { id: string; paused: boolean }) => { await api.pauseScheduledJob(input.id, input.paused); return true; },
    onSuccess: refresh,
  });
  const deleteAction = useHubMutation({
    verb: "delete this job",
    mutationFn: async (id: string) => { await api.deleteScheduledJob(id); return true; },
    onSuccess: refresh,
  });
  const jobs = query.data?.jobs ?? [];
  // Counts only, and only for the people who run the household: how many jobs someone else at home has.
  const others = isOwnerOrAdminRole(person.role) ? query.data?.others ?? null : null;
  const busy = pauseAction.busy || deleteAction.busy;
  return (
    <section aria-label={i18n._({ id: "Routines", message: "Routines" })} className="flex flex-col gap-3">
      {query.isLoading ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "Loading…", message: "Loading…" })}</p> : null}
      {query.isError ? <p role="alert" className="text-supporting text-muted-foreground">{i18n._({ id: "Could not load your routines. Check your connection and try again.", message: "Could not load your routines. Check your connection and try again." })} <Button type="button" variant="outline" onClick={() => void query.refetch()}>{i18n._({ id: "Retry", message: "Retry" })}</Button></p> : null}
      {query.data && jobs.length === 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "Nothing is scheduled.", message: "Nothing is scheduled." })}</p> : null}
      {jobs.length > 0 ? (
        <ItemGroup variant="card">
          {jobs.map((job, index) => (
            <Fragment key={job.id}>
              {index > 0 ? <ItemSeparator variant="inset" /> : null}
              <Item size="setting">
                <ItemContent>
                  <ItemTitle>{job.title}</ItemTitle>
                  <ItemDescription clamp={false}>{nextRunLine(job)}</ItemDescription>
                  <ItemDescription clamp={false}>{lastResultLine(job.lastResult)}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch size="md" disabled={busy} checked={job.paused} aria-label={i18n._({ id: "Paused: {title}", message: "Paused: {title}", values: { title: job.title } })} onCheckedChange={(checked) => void pauseAction.run({ id: job.id, paused: checked })} />
                  <Button type="button" variant="ghost" disabled={busy} aria-label={i18n._({ id: "Delete {title}", message: "Delete {title}", values: { title: job.title } })} onClick={() => void deleteAction.run(job.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </ItemGroup>
      ) : null}
      {others && others > 0 ? <HouseholdNotice others={others} /> : null}
    </section>
  );
}
