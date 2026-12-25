// SC6: the session record. Everything the session did, in time order and in plain words, from the hub's own trail; a checkpoint row can be undone.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ActivityFeed, type ActivityFeedItem } from "@maipai/ui/src/elements/activity-feed";
import { TerminalBlock } from "@maipai/ui/src/elements/terminal-block";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { Button } from "@maipai/ui/src/ui/button";
import { formatDate, formatDateTime } from "@/lib/format";
import { codeErrorLine } from "./codeShared";
import { Stack } from "./layout";
import { codeApi, type CodeEvent, type CodeSession } from "./codeApi";
import { checkpointLine, type SessionActivity } from "./codeTranscript";

const text = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value) : "");

export function eventWords(event: CodeEvent): string {
  const d = event.detail;
  switch (event.kind) {
    case "command": return i18n._({ id: "Ran {command}", message: "Ran {command}", values: { command: text(d.command) } });
    case "file_write": return i18n._({ id: "Wrote {path}", message: "Wrote {path}", values: { path: text(d.path) } });
    case "approval": {
      const target = text(d.target);
      if (target && d.answer === "revoked") return i18n._({ id: "Took back the allowance for {target}", message: "Took back the allowance for {target}", values: { target } });
      if (target && d.answer === "deny") return i18n._({ id: "Said no to {target}", message: "Said no to {target}", values: { target } });
      if (target && d.answer === "allow" && d.scope === "session") return i18n._({ id: "Allowed {target} for this session", message: "Allowed {target} for this session", values: { target } });
      if (target && d.answer === "allow") return i18n._({ id: "Allowed {target} once", message: "Allowed {target} once", values: { target } });
      return i18n._({ id: "You answered a request", message: "You answered a request" });
    }
    case "stopped": return i18n._({ id: "The run stopped", message: "The run stopped" });
    case "checkpoint_restored": return i18n._({ id: "You went back to a checkpoint", message: "You went back to a checkpoint" });
    case "host_allowed": return i18n._({ id: "Allowed the site {host}", message: "Allowed the site {host}", values: { host: text(d.host) } });
    case "host_blocked": return i18n._({ id: "Blocked the site {host}", message: "Blocked the site {host}", values: { host: text(d.host) } });
    case "secret_found": return i18n._({ id: "Found a secret in {path} and held it back", message: "Found a secret in {path} and held it back", values: { path: text(d.path) } });
    case "push": return i18n._({ id: "Pushed the branch {branch}", message: "Pushed the branch {branch}", values: { branch: text(d.branch) } });
    case "pull_request": return i18n._({ id: "Opened a pull request", message: "Opened a pull request" });
    case "folder_import": return i18n._({ id: "Brought in a folder from the hub", message: "Brought in a folder from the hub" });
    case "folder_import_refused": return i18n._({ id: "Did not bring in a folder", message: "Did not bring in a folder" });
    case "folder_apply": return i18n._({ id: "Saved the changes to the folder", message: "Saved the changes to the folder" });
    case "folder_apply_refused": return i18n._({ id: "Did not save the changes to the folder", message: "Did not save the changes to the folder" });
    default: return i18n._({ id: "Something else happened", message: "Something else happened" });
  }
}

export function ActivityTab({ session, activity, onUndo, busy }: { session: CodeSession; activity: SessionActivity; onUndo: (checkpointId: string) => void; busy: boolean }) {
  // SC6: null is the whole record; a number steps through it one entry at a time.
  const [step, setStep] = useState<number | null>(null);
  const events = useQuery({ queryKey: ["code-events", session.id, session.last_activity_at], queryFn: () => codeApi.events(session.id), retry: false });
  return (
    <AsyncState data={events.data} error={events.isError} isFetching={events.isFetching} onRetry={() => void events.refetch()} errorMessage={codeErrorLine(events.error, i18n._({ id: "Could not read the session record. Try again.", message: "Could not read the session record. Try again." }))} loadingLabel={i18n._({ id: "Loading the session record", message: "Loading the session record" })}>
      {(record) => {
        // The nth run of a command takes the nth output the transcript kept for that same command.
        const used = new Map<string, number>();
        const outputOf = (command: string) => {
          const nth = used.get(command) ?? 0;
          used.set(command, nth + 1);
          return activity.commands.filter((run) => run.command === command)[nth];
        };
        const rows: { at: string; item: ActivityFeedItem }[] = record.map((event) => {
          const run = event.kind === "command" ? outputOf(text(event.detail.command)) : undefined;
          return { at: event.at, item: { id: event.id, title: eventWords(event), meta: formatDateTime(event.at, { year: undefined }), ...(run && run.lines.length > 0 ? { line: <TerminalBlock command={run.command} lines={run.lines} truncated={run.truncated} done={run.status !== "running"} streaming={run.status === "running"} exitCode={run.exitCode} /> } : {}) } };
        });
        for (const checkpoint of session.checkpoints ?? []) rows.push({ at: checkpoint.at, item: { id: checkpoint.id, title: checkpointLine(checkpoint.label, checkpoint.files), meta: formatDateTime(checkpoint.at, { year: undefined }), action: <Button size="sm" variant="outline" disabled={busy} onClick={() => onUndo(checkpoint.id)}>{i18n._({ id: "Undo", message: "Undo" })}</Button> } });
        rows.sort((a, b) => a.at.localeCompare(b.at));
        const at = step === null || rows.length === 0 ? null : Math.min(step, rows.length - 1);
        const days: { id: string; label: string; items: ActivityFeedItem[] }[] = [];
        for (const row of at === null ? rows : [rows[at]!]) {
          const label = formatDate(row.at);
          if (days.at(-1)?.label !== label) days.push({ id: label, label, items: [] });
          days.at(-1)!.items.push(row.item);
        }
        const feed = <ActivityFeed label={i18n._({ id: "Session record", message: "Session record" })} groups={days} empty={<EmptyState icon="clock" text={i18n._({ id: "What this session does shows here.", message: "What this session does shows here." })} />} />;
        if (rows.length < 2) return feed;
        return (
          <Stack gap="tight">
            <Stack row gap="tight" className="items-center">
              {at === null ? <Button size="sm" variant="outline" onClick={() => setStep(0)}>{i18n._({ id: "Step through", message: "Step through" })}</Button> : (
                <>
                  <Button size="sm" variant="outline" disabled={at === 0} onClick={() => setStep(at - 1)}>{i18n._({ id: "Previous", message: "Previous" })}</Button>
                  <Button size="sm" variant="outline" disabled={at === rows.length - 1} onClick={() => setStep(at + 1)}>{i18n._({ id: "Next", message: "Next" })}</Button>
                  <span className="text-supporting text-muted-foreground">{i18n._({ id: "{n} of {total}", message: "{n} of {total}", values: { n: at + 1, total: rows.length } })}</span>
                  <Button size="sm" variant="ghost" onClick={() => setStep(null)}>{i18n._({ id: "Show all", message: "Show all" })}</Button>
                </>
              )}
            </Stack>
            {feed}
          </Stack>
        );
      }}
    </AsyncState>
  );
}
